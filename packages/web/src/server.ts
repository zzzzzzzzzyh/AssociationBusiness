import {existsSync} from 'node:fs';
import {createServer, type IncomingMessage} from 'node:http';
import {readFile, mkdir, unlink, writeFile} from 'node:fs/promises';
import {resolve, extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {LogicIndexEngine, SqliteIndexStore, decodeRuleExchange, encodeRulePack, ruleMarkdown, loadModelConfig, saveModelConfig, RuleWorkspace, RuleWorkspaceError, indexPath, LayerConfigSchema, LayersConfigFileSchema, parseRuleData, ModelConfigSchema, modelConnection, SafeIdSchema, type ModelConfig} from '@logic-index/core';
import {mineDocument} from '@logic-index/miner';
import {createLogicIndexMcpHttpHandler, mcpHttpPath} from '@logic-index/mcp-server';
import {checkModels, ModelCheckInput} from './model-check.js';
import {DocumentJobQueue} from './document-jobs.js';
export interface WebAdminOptions {rootDir:string; dbPath?:string; host?:string; port?:number; mcpToken?:string}
class HttpError extends Error {constructor(readonly status:number,message:string){super(message);}}
const MASK='********';
const modelKinds=['chat','embedding'] as const;
function publicModel(config:ModelConfig){
 const result={...config,apiKey:config.apiKey?MASK:''};
 for(const kind of modelKinds){
  const {baseUrl,apiKey}=modelConnection(config,kind);
  result[`${kind}BaseUrl`]=baseUrl;
  result[`${kind}ApiKey`]=apiKey?MASK:'';
 }
 return result;
}
function updateModel(old:ModelConfig,data:Record<string,unknown>){
 const next={...old,...data};
 if(data.apiKey===undefined||data.apiKey===MASK)next.apiKey=old.apiKey;
 for(const kind of modelKinds){
  const addressField=`${kind}BaseUrl` as const;
  const keyField=`${kind}ApiKey` as const;
  if(data[addressField]===undefined&&data[keyField]===undefined)continue;
  const previous=modelConnection(old,kind);
  const address=data[addressField];
  const changed=typeof address==='string'&&address.trim().replace(/\/+$/,'')!==previous.baseUrl.trim().replace(/\/+$/,'');
  if(data[keyField]===undefined||data[keyField]===MASK)next[keyField]=changed?'':previous.apiKey;
  if(address===undefined)next[addressField]=previous.baseUrl;
 }
 return ModelConfigSchema.parse(next);
}
const CAP=20*1024*1024;
const LayerSettingsInput=z.object({
 ...LayersConfigFileSchema.shape,
 layers:z.array(LayerConfigSchema.partial({id:true})),
});
async function body(req:IncomingMessage){const chunks:Buffer[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>CAP)throw new HttpError(413,'Request exceeds 20 MB');chunks.push(Buffer.from(chunk));}return Buffer.concat(chunks);}
function json(data:Buffer){try{return JSON.parse(data.toString('utf8'));}catch{throw new HttpError(400,'Invalid JSON');}}
const Query=z.object({mode:z.enum(['queryNodesWithContext','lookupByTags']).default('queryNodesWithContext'),query:z.string().optional(),tags:z.array(z.string()).default([]),code_paths:z.array(z.string()).optional(),layers:z.array(SafeIdSchema).optional(),includeDrafts:z.boolean().optional(),includeGlobal:z.boolean().optional(),limit:z.number().int().nonnegative().max(1000).optional()});
/** Starts a listening server. Close the returned server to release HTTP and SQLite resources. */
export async function createWebAdminServer(options:WebAdminOptions){
 const root=resolve(options.rootDir),store=new SqliteIndexStore(indexPath(root,options.dbPath)),engine=new LogicIndexEngine(root,store);
 const workspace=new RuleWorkspace(engine);
 const publicDir=['../public/','../../public/'].map(p=>fileURLToPath(new URL(p,import.meta.url))).find(p=>existsSync(join(p,'index.html')))!;
 async function rebuild(){const lint=workspace.lint();try{return {rebuilt:true,manifest:await workspace.rebuild(),lint};}catch(e){return {rebuilt:false,lint,error:String(e)};}}
 try{await workspace.initialize();}catch(error){engine.close();throw error;}
 let documentJobs:DocumentJobQueue;
 try{
  documentJobs=new DocumentJobQueue(store.db,async (input,signal)=>{
   if(!workspace.getConfig().layers.some(layer=>layer.id===input.layer))throw new Error('目标逻辑层已不存在。');
   return mineDocument({...input,rootDir:root,sourceName:input.sourceName??input.filename,workspace,signal});
  });
 }catch(error){engine.close();throw error;}
 const mcp=createLogicIndexMcpHttpHandler(engine,workspace,{host:options.host,token:options.mcpToken});
 // Serialize workspace reads and writes so updates and index snapshots stay consistent.
 let queue:Promise<unknown>=Promise.resolve();
 const server=createServer((req,res)=>{
 if(req.url?.split('?',1)[0]===mcpHttpPath){void mcp(req,res);return;}
 const run=async()=>{const send=(status:number,value:unknown)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
 try{
 const url=new URL(req.url??'/', 'http://localhost'),path=decodeURIComponent(url.pathname),method=req.method??'GET';
 if(!path.startsWith('/api/')){if(method!=='GET'&&method!=='HEAD')throw new HttpError(404,'Not found');const assets:Record<string,string>={'/':'index.html','/index.html':'index.html','/styles.css':'styles.css','/app.js':'app.js'};const asset=assets[path];if(!asset)throw new HttpError(404,'Not found');const data=await readFile(join(publicDir,asset));res.writeHead(200,{'Content-Type':asset.endsWith('.html')?'text/html; charset=utf-8':asset.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});res.end(method==='HEAD'?undefined:data);return;}
 const input=async()=>{if(!req.headers['content-type']?.startsWith('application/json'))throw new HttpError(400,'Expected application/json');return json(await body(req));};
 const nodes=()=>workspace.list();
 const find=async(id:string)=>{SafeIdSchema.parse(id);const n=(await nodes()).find(n=>n.id===id);if(!n)throw new HttpError(404,'Unknown node');return n;};
 if(path==='/api/health'&&method==='GET')return send(200,{ok:true});
 if(path==='/api/lint'&&method==='GET')return send(200,workspace.lint());
 if(path==='/api/miner/jobs'&&method==='GET')return send(200,{jobs:documentJobs.list()});
 if(path.startsWith('/api/miner/jobs/')&&method==='GET'){
  const job=documentJobs.get(SafeIdSchema.parse(path.slice('/api/miner/jobs/'.length)));
  if(!job)throw new HttpError(404,'Unknown document extraction job');
  return send(200,{job});
 }
 if(path==='/api/index/rebuild'&&method==='POST'){const result=await rebuild();return send(result.rebuilt?200:400,result.rebuilt?result:{...result,error:result.error??'Knowledge base validation failed'});}
 if(path==='/api/config/layers'){
  if(method==='GET')return send(200,workspace.getConfig());
  if(method==='PUT'){
   const settings=LayerSettingsInput.parse(await input());
   const config=LayersConfigFileSchema.parse({
    ...settings,
    layers:settings.layers.map(layer=>({...layer,id:layer.id??randomUUID()})),
   });
   await workspace.configure(config);
   return send(200,config);
  }
 }
 if(path==='/api/config/model'){
  const old=await loadModelConfig(root);
  if(method==='GET')return send(200,publicModel(old));
  if(method==='PUT'){
   const data=z.record(z.string(),z.unknown()).parse(await input());
   const config=updateModel(old,data);
   await saveModelConfig(root,config);
   return send(200,publicModel(config));
  }
 }
 if(path==='/api/config/model/check'&&method==='POST'){
  const cancelled=new AbortController();
  res.once('close',()=>cancelled.abort());
  const settings=ModelCheckInput.parse(await input());
  const saved=await loadModelConfig(root);
  const checks=await checkModels(settings,modelConnection(saved,settings.kind),cancelled.signal);
  if(!res.destroyed)return send(200,checks);
  return;
 }
 if(path==='/api/nodes'&&method==='GET'){let all=await nodes();for(const key of ['layer','status','tag','q']){const value=url.searchParams.get(key);if(value)all=all.filter(n=>key==='tag'?n.tags.includes(value):key==='q'?JSON.stringify(n).toLowerCase().includes(value.toLowerCase()):n[key as 'layer'|'status']===value);}return send(200,all);}
 if(path==='/api/nodes'&&method==='POST'){const data=await input(),v=parseRuleData(data);if((await nodes()).some(n=>n.id===v.id))throw new HttpError(409,'Node ID already exists');return send(201,await workspace.save(v,true));}
 if(path==='/api/rules/batch'&&method==='POST'){
  const {ids,action}=z.object({
   ids:z.array(SafeIdSchema).min(1),
   action:z.enum(['publish','deprecate','delete']),
  }).parse(await input());
  return send(200,{ids:await workspace.applyBatch(ids,action)});
 }
 const match=path.match(/^\/api\/nodes\/([^/]+)(\/status)?$/);
 if(match){const id=match[1],old=await find(id);if(match[2]&&method==='PATCH'){const {status}=z.object({status:z.enum(['DRAFT','ACTIVE','DEPRECATED'])}).parse(await input());return send(200,await workspace.setStatus(id,status));}if(!match[2]){if(method==='GET')return send(200,old);if(method==='PUT'){const data=await input();if(data.id!==undefined&&data.id!==id)throw new HttpError(409,'Node ID cannot change');const v=parseRuleData({...old,...data,id});return send(200,await workspace.save(v,false));}if(method==='DELETE'){await workspace.remove(id);return send(200,{deleted:true});}}}
 if(path==='/api/rules/import'&&method==='POST'){
   const filename=z.string().min(1).parse(url.searchParams.get('filename'));
   const {rules,config}=decodeRuleExchange(filename,await body(req));
   return send(200,await workspace.importStructured(rules,config));
 }
 if(method==='GET'&&(path==='/api/rules/export'||path.startsWith('/api/rules/export/'))){
   const id=path==='/api/rules/export'?undefined:SafeIdSchema.parse(path.slice('/api/rules/export/'.length));
   const pack=id?undefined:workspace.exportPack();
   const data=id?ruleMarkdown(workspace.exportRule(id)):encodeRulePack(pack!.config,pack!.rules);
   res.writeHead(200,{
     'Content-Type':id?'text/markdown; charset=utf-8':'application/zip',
     'Content-Disposition':`attachment; filename="${id?id+'.md':'logic-index-rules.zip'}"`,
     'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
   });
   res.end(data);
   return;
 }
 if(path==='/api/miner/upload'&&method==='POST'){
 const bytes=await body(req),type=req.headers['content-type']??'';let data:Record<string,unknown>,file:Buffer;
 if(type.startsWith('multipart/form-data')){let form:FormData;try{form=await new Response(new Uint8Array(bytes),{headers:{'Content-Type':type}}).formData();}catch{throw new HttpError(400,'Invalid multipart form');}const f=form.get('file');if(!f||typeof f==='string')throw new HttpError(400,'Missing file');data=Object.fromEntries([...form.entries()].filter(([,v])=>typeof v==='string'));data.filename=f.name;file=Buffer.from(await f.arrayBuffer());if(typeof data.tags==='string')try{data.tags=JSON.parse(data.tags);}catch{data.tags=String(data.tags).split(',').map((t:string)=>t.trim()).filter(Boolean);}}
 else if(type.startsWith('application/json')){data=json(bytes);const b=z.string().min(1).parse(data.contentBase64);if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(b))throw new HttpError(400,'Invalid base64');file=Buffer.from(b,'base64');}else throw new HttpError(400,'Expected JSON or multipart/form-data');
 const v=z.object({filename:z.string().min(1),layer:SafeIdSchema,tags:z.array(z.string().min(1)).optional(),sourceName:z.string().trim().min(1).optional()}).parse(data);
 if(/[\\/\x00]/.test(v.filename)||!['.md','.txt','.pdf','.docx'].includes(extname(v.filename).toLowerCase()))throw new HttpError(400,'Use a plain .md, .txt, .pdf or .docx filename');
 if(!(workspace.getConfig()).layers.some(l=>l.id===v.layer))throw new HttpError(400,'Unknown layer');
 const id=randomUUID(),dir=join(root,'.logic-index','uploads');
 await mkdir(dir,{recursive:true});
 const filePath=join(dir,id+extname(v.filename).toLowerCase());
 await writeFile(filePath,file,{flag:'wx'});
 let job;
 try{job=documentJobs.enqueue(id,{...v,filePath});}
 catch(error){await unlink(filePath).catch(()=>{});throw error;}
 return send(202,{job});
 }
 if(path==='/api/query'&&method==='POST'){const v=Query.parse(await input());return send(200,v.mode==='lookupByTags'?await engine.lookupByTags(v):v.includeDrafts?await engine.queryNodesWithContext(v):await engine.searchRules(v));}
 throw new HttpError(404,'Not found');
 }catch(e){if(!res.destroyed)send(e instanceof HttpError||e instanceof RuleWorkspaceError?e.status:e instanceof z.ZodError||e instanceof URIError?400:500,{error:e instanceof Error?e.message:String(e)});}};
 if(req.method==='POST'&&req.url==='/api/config/model/check')void run();
 else queue=queue.then(run,run);
 });
 server.on('close',()=>{void documentJobs.stop().finally(()=>engine.close());});
 try{await new Promise<void>((done,fail)=>{server.once('error',fail);server.listen(options.port??3721,options.host??'127.0.0.1',()=>{server.off('error',fail);done();});});}catch(e){engine.close();throw e;}
 try{documentJobs.resume();}catch(error){server.close();throw error;}
 return server;
}


