import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {ModelConfigSchema,RuleWorkspace,SqliteIndexStore,indexPath,parseRuleData} from '@logic-index/core';
import {extractCodeSignals,mineCode,mineDocument,extractDocumentClauses,sanitizeBusinessText} from '@logic-index/miner';
const packageRoot=fileURLToPath(new URL('../../',import.meta.url));
const run=promisify(execFile);
function persistedDrafts(root:string){
 const store=new SqliteIndexStore(indexPath(root));
 try{return store.getDrafts();}finally{store.close();}
}
async function fixture(t:{after:(fn:()=>Promise<void>)=>void}){const path=await mkdtemp(join(packageRoot,'.miner-test-'));t.after(()=>rm(path,{recursive:true,force:true}));return path;}
const source=`enum OrderState { Pending='待审批', Approved='已批准' }
type PaymentState = '已支付' | '未支付';
const transitions = { pending: ['approved'] };
@RequiresPermission('审批授权')
class OrderService {
 approveOrder() { if (!allowed) { throw new Error('只有负责人可以审批'); } }
}
describe('订单审批',()=> { it('已关闭订单不能审批',()=>{}); });`;

test('document mining reuses same-layer tags and proposes a revision in one comparison call', async t => {
 const root=await fixture(t);
 const store=new SqliteIndexStore(indexPath(root));
 const workspace=new RuleWorkspace({rootDir:root,store});
 const requests: unknown[]=[];
 const server=createServer(async(req,res)=>{
  let body='';
  for await(const chunk of req)body+=chunk;
  const payload=JSON.parse(JSON.parse(body).messages[1].content);
  requests.push(payload);
  const result=Array.isArray(payload)
   ? {decisions:[{id:payload[0].draft.id,action:'revise',target_id:'FEE',body:'应公示会费标准，并至少提前三十天公布。'}]}
   : {cards:[{title:'会费标准公示',body:'应至少提前三十天公布会费标准。',reuse_tags:['会费'],new_tags:['会费','公示'],source_indices:[0]}]};
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
 });
 try {
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const original=parseRuleData({id:'FEE',layer:'business-baseline',title:'会费标准公示',status:'ACTIVE',tags:['会费'],body:'应公示会费标准。'});
  await workspace.importMined([original]);
  await workspace.setStatus(original.id,'ACTIVE');
  const filePath=join(root,'fees.md');await writeFile(filePath,'第一条 应至少提前三十天公布会费标准。');
  const modelConfig=ModelConfigSchema.parse({enabled:true,baseUrl:`http://127.0.0.1:${address.port}/v1`,apiKey:'test',chatModel:'test'});
  const [draft]=await mineDocument({filePath,rootDir:root,layer:original.layer,workspace,modelConfig});
  assert.equal(requests.length,2);
  assert.deepEqual((requests[0] as { existing_tags:string[] }).existing_tags,['会费']);
  assert.equal(draft.id,original.id);
  assert.deepEqual(draft.tags,['会费','公示']);
  assert.equal(draft.status,'DRAFT');
  assert.equal(workspace.publishedInLayer(original.layer)[0].body,original.body);
 } finally {
  store.close();
  if(server.listening)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 }
});
test('AST signals, identifiers, stable hash and source changes',async t=>{
 const dir=await fixture(t);await writeFile(join(dir,'order.ts'),source);
 const result=await extractCodeSignals(dir);assert.deepEqual(new Set(result.signals.map(s=>s.type)),new Set(['state','guard','permission','test']));assert.ok(result.identifiers.includes('OrderService'));assert.ok(result.identifiers.includes('approveOrder'));assert.ok(result.signals.some(s=>s.messages.includes('只有负责人可以审批')));
 assert.equal(result.hash,(await extractCodeSignals(dir)).hash);await writeFile(join(dir,'order.ts'),source.replace('只有负责人','只有管理员'));assert.notEqual(result.hash,(await extractCodeSignals(dir)).hash);
});
test('sanitizer removes symbols and paths without removing longer business words',()=>{
 const result=sanitizeBusinessText('OrderService approveOrder 订单审批 src/order.ts D:\\repo\\order.ts paid unpaid',['OrderService','approveOrder','paid']);assert.equal(result,'订单审批 unpaid');
});
test('zero-config code mining, cache, outDir and tag map',async t=>{
 const root=await fixture(t),dir=join(root,'source');await mkdir(dir);await writeFile(join(dir,'order.ts'),source);
 const options={dir,rootDir:root,tags:['orders'],layer:'business-baseline',tagMapOut:join(root,'.logic-index','tag-map.yaml')};
 const first=await mineCode(options);assert.ok(first.length>=4);assert.ok(first.every(n=>n.status==='DRAFT'&&n.tags.includes('orders')));assert.ok(first.every(n=>!n.body.includes('OrderService')&&!n.body.includes('order.ts')));assert.match(await readFile(options.tagMapOut,'utf8'),/mappings:/);
 const second=await mineCode(options);assert.deepEqual(first.map(n=>n.id),second.map(n=>n.id));assert.equal(persistedDrafts(root).length,first.length);
 const out=await mineCode({...options,outDir:join(root,'custom-nodes')});assert.ok(out.every(n=>n.filePath?.includes('custom-nodes')));
});
for(const extension of ['md','txt'])test('Chinese policy '+extension+' preserves source slices and records document provenance',async t=>{
 const root=await fixture(t),filePath=join(root,'policy.'+extension);const original='# 协会管理办法\r\n\r\n第一章 总则\r\n第一条 为加强管理制定本办法。\r\n第二章 业务要求\r\n第二条 会员应当按时缴费。\r\n不得拖欠。\r\n第三条 支出必须经过审批。\r\n附录 说明\r\n第四条 联系地址。\r\n';await writeFile(filePath,original);
 const clauses=await extractDocumentClauses(filePath);assert.deepEqual(clauses.map(c=>c.clause),['第二条','第三条']);for(const c of clauses)assert.equal(c.text,original.slice(c.start,c.end));
 const nodes=await mineDocument({filePath,rootDir:root,layer:'policy-advisory',tags:['membership'],sourceName:'协会办法'});assert.equal(nodes.length,2);for(const [index,n] of nodes.entries()){assert.equal(n.status,'DRAFT');assert.equal(n.body,clauses[index].text.trim());assert.equal(n.provenance.source,'协会办法');assert.equal(n.provenance.method,'document');assert.ok(n.provenance.created_at);assert.equal(n.citation,undefined);}assert.equal(persistedDrafts(root).length,2);
 assert.equal((await mineDocument({filePath,rootDir:root,layer:'policy-advisory',maxClauses:0})).length,0);
});
test('CLI lint and build create a persistent SQLite index and manifest',async t=>{
 const root=await fixture(t);const cli=join(packageRoot,'dist','cli.js');
 const lint=await run(process.execPath,[cli,'lint','--root',root]);assert.equal(JSON.parse(lint.stdout).valid,true);
 const db=join(root,'custom.sqlite');await run(process.execPath,[cli,'build','--root',root,'--db',db]);assert.ok((await readFile(db)).subarray(0,16).toString().startsWith('SQLite format 3'));assert.deepEqual(JSON.parse(await readFile(join(root,'generated','manifest.json'),'utf8')),[]);
 const sample=join(packageRoot,'../../examples/LogicIndexEngine/nodes/business-baseline/NODE-001.md');
 const imported=await run(process.execPath,[cli,'rules:import','--root',root,'--db',db,'--file',sample]);
 assert.equal(JSON.parse(imported.stdout).pending,1);
 await assert.rejects(run(process.execPath,[cli,'mine:doc','--root',root]),/Missing --file/);
});
test('model extraction groups document fragments and preserves manual tags',async t=>{
 const root=await fixture(t),dir=join(root,'source');await mkdir(dir);await writeFile(join(dir,'order.ts'),source);let calls=0;
 const server=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{calls++;const input=JSON.parse(body);assert.equal(input.response_format.type,'json_object');const doc=input.messages[0].content.startsWith('Extract actionable');res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(doc?{cards:[{title:'协会收费要求',body:'会员须缴费；支出须审批。',tags:['fees'],source_indices:[0,1]}]}:{cards:[{title:'审批约束',body:'OrderService 只有负责人可以审批',tags:['orders','审批权限']}]})}}]}));});});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>((r,reject)=>server.close(e=>e?reject(e):r())));const address=server.address();assert.ok(address&&typeof address==='object');
 const modelConfig=ModelConfigSchema.parse({enabled:true,baseUrl:`http://127.0.0.1:${address.port}/v1`,apiKey:'test',chatModel:'test'});
 const options={dir,rootDir:root,tags:['orders'],layer:'baseline',modelConfig};const [code]=await mineCode(options);assert.deepEqual(code.tags,['orders','审批权限']);await mineCode(options);assert.equal(calls,1);
 const filePath=join(root,'policy.md');await writeFile(filePath,'第一条 会员必须缴费。\n第二条 支出必须审批。');const nodes=await mineDocument({filePath,rootDir:root,layer:'baseline',tags:['policy','fees'],modelConfig});assert.equal(nodes.length,1);assert.equal(nodes[0].title,'协会收费要求');assert.equal(nodes[0].body,'会员须缴费；支出须审批。');assert.deepEqual(nodes[0].tags,['policy','fees']);assert.equal(nodes[0].citation,undefined);assert.equal(calls,2);
});

