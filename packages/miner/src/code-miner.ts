import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {readdir,readFile,mkdir,writeFile} from 'node:fs/promises';
import {join,relative,resolve,dirname,sep,basename} from 'node:path';
import * as ts from 'typescript/unstable/ast';
import {API} from 'typescript/unstable/sync';
import {z} from 'zod';
import {stringify} from 'yaml';
import {importMinedRules,loadModelConfig,modelConnection,indexPath,RuleTagsDescription,SqliteIndexStore,type RuleInput,LogicNodeFrontmatterSchema,type LogicNode,type ModelConfig} from '@logic-index/core';
import {extractJson} from './llm.js';
import {sanitizeBusinessText} from './sanitizer.js';
export interface CodeSignal{type:'state'|'guard'|'permission'|'test';file:string;line:number;text:string;messages:string[]}
export interface CodeSignals{signals:CodeSignal[];identifiers:string[];hash:string}
export interface MineCodeOptions{dir:string;tags:string[];layer:string;rootDir:string;sourceRoot?:string;outDir?:string;tagMapOut?:string;modelConfig?:ModelConfig;dbPath?:string}
export async function extractCodeSignals(dir:string):Promise<CodeSignals>{
 const signals:CodeSignal[]=[],identifiers=new Set<string>();
 async function walk(folder:string):Promise<void>{
 for(const entry of (await readdir(folder,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
 if(entry.isSymbolicLink()||['node_modules','.git','dist','build','.logic-index'].includes(entry.name))continue;
 const path=join(folder,entry.name);if(entry.isDirectory()){await walk(path);continue;}
 if(!/\.(tsx?|jsx?|py|java|go)$/.test(path))continue;
 const source=await readFile(path,'utf8'),file=relative(resolve(dir),path).replaceAll('\\','/');
 if(/\.(py|java|go)$/.test(path)){
 for(const m of source.matchAll(/(?:class|def|func|interface)\s+(\w+)/g))identifiers.add(m[1]);
 source.split('\n').forEach((text,i)=>{const type=/\bif\b.*(?:throw|raise|panic)/.test(text)?'guard':/@.*(?:auth|permission|role)/i.test(text)?'permission':/\b(?:enum|\w*[Ss]tate\w*|\w*[Tt]ransition\w*)\b/.test(text)?'state':/\b(?:describe|it|test)\s*\(/.test(text)?'test':undefined;if(type)signals.push({type,file,line:i+1,text:text.trim(),messages:[...text.matchAll(/["']([^"']+)["']/g)].map(m=>m[1])});});continue;
 }
 const api=new API({cwd:resolve(dir)});
 try {const snapshot=api.updateSnapshot({openFiles:[path]});const ast=snapshot.getDefaultProjectForFile(path)?.program.getSourceFile(path);if(!ast)throw new Error('Cannot parse source: '+path);
 const strings=(node:ts.Node)=>{const out:string[]=[];const visit=(n:ts.Node)=>{if(ts.isStringLiteralLikeNode(n))out.push(n.text);n.forEachChild(visit);};visit(node);return out;};
 const add=(type:CodeSignal['type'],node:ts.Node,messages=strings(node))=>signals.push({type,file,line:ast.getLineAndCharacterOfPosition(node.getStart(ast)).line+1,text:node.getText(ast),messages});
 const visit=(node:ts.Node)=>{
 if((ts.isClassDeclaration(node)||ts.isInterfaceDeclaration(node)||ts.isFunctionDeclaration(node)||ts.isMethodDeclaration(node)||ts.isEnumDeclaration(node)||ts.isTypeAliasDeclaration(node)||ts.isVariableDeclaration(node))&&node.name)identifiers.add(node.name.getText(ast));
 if(ts.isEnumDeclaration(node))add('state',node,node.members.map(m=>m.initializer&&ts.isStringLiteralLikeNode(m.initializer)?m.initializer.text:m.name.getText(ast).replaceAll('_',' ').toLowerCase()));
 if(ts.isTypeAliasDeclaration(node)&&ts.isUnionTypeNode(node.type)&&node.type.types.every(t=>ts.isLiteralTypeNode(t)&&ts.isStringLiteral(t.literal)))add('state',node);
 if(ts.isVariableDeclaration(node)&&/state|transition/i.test(node.name.getText(ast))&&node.initializer&&ts.isObjectLiteralExpression(node.initializer))add('state',node);
 if(ts.isIfStatement(node)){const branch=node.thenStatement;if(ts.isThrowStatement(branch)||(ts.isBlock(branch)&&branch.statements.some(ts.isThrowStatement)))add('guard',node);}
 if(ts.isDecorator(node)&&/auth|permission|role|guard|access/i.test(node.getText(ast)))add('permission',node);
 if(ts.isCallExpression(node)){const name=node.expression.getText(ast);if(/^(?:describe|it|test)(?:\.(?:only|skip|todo))?$/.test(name)&&node.arguments[0]&&ts.isStringLiteralLikeNode(node.arguments[0]))add('test',node.arguments[0],[node.arguments[0].text]);else if(/auth|permission|role|guard|access/i.test(name))add('permission',node);if(/table|entity/i.test(name))for(const s of strings(node))identifiers.add(s);}
 node.forEachChild(visit);
 };visit(ast);
 } finally {api.close();}
 }}await walk(resolve(dir));const names=[...identifiers].sort();return {signals,identifiers:names,hash:createHash('sha256').update(JSON.stringify({signals,identifiers:names})).digest('hex')};
}
const Drafts=z.object({cards:z.array(z.object({
 title:z.string().min(1),body:z.string().min(1),tags:z.array(z.string().trim().min(1)).default([]),
}))});
const codePrompt = [
 'Distill actionable business rules from code signals. Return JSON {"cards":[{"title":"申报评审角色权限","body":"业务规则正文","tags":["申报","评审权限"]}]}',
 'Use surrounding business context from the supplied signals and scope tags to understand what the rule governs. Keep paths and implementation identifiers out of the rule and tags. Copy an equivalent label from existing_tags when available.',
 RuleTagsDescription,
].join(' ');

function codeTagVocabulary(root: string, layer: string, dbPath?: string) {
 const path=indexPath(root,dbPath);
 if(path===':memory:'||!existsSync(path))return [];
 const store=new SqliteIndexStore(path);
 try {
  return [...new Set(store.getNodes()
   .filter(rule=>rule.status==='ACTIVE'&&rule.layer===layer)
   .flatMap(rule=>rule.tags))].sort();
 } finally { store.close(); }
}
/** outDir, when specified, is the nodes directory; cards are grouped beneath it by layer. */
export async function mineCode(o:MineCodeOptions):Promise<LogicNode[]>{
 const extracted=await extractCodeSignals(o.dir),config=o.modelConfig??await loadModelConfig(o.rootDir);
 const chatEnabled=config.enabled&&config.chatEnabled!==false;
 const connection=modelConnection(config,'chat');
 const existingTags=chatEnabled&&connection.baseUrl&&connection.apiKey&&config.chatModel?codeTagVocabulary(o.rootDir,o.layer,o.dbPath):[];
 const key=createHash('sha256').update(JSON.stringify({version:2,hash:extracted.hash,dir:resolve(o.dir),tags:o.tags,layer:o.layer,existingTags,model:[chatEnabled,connection.baseUrl,config.chatModel,Boolean(connection.apiKey)]})).digest('hex');
 const cache=join(o.rootDir,'.logic-index','miner-cache',key+'.json');let drafts:z.infer<typeof Drafts>;
 try{drafts=Drafts.parse(JSON.parse(await readFile(cache,'utf8')));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;
 drafts=await extractJson(config,codePrompt,{signals:extracted.signals,scope_tags:o.tags,existing_tags:existingTags},Drafts)??{cards:extracted.signals.map(s=>{const messages=s.messages.map(m=>sanitizeBusinessText(m,extracted.identifiers)).filter(Boolean);const body=s.type==='state'?`允许的业务状态：${messages.join('、')||'待确认'}。`:messages.join('；')||(s.type==='permission'?'业务操作必须经过授权。':'操作须满足业务前置条件，具体条件待确认。');return {title:body.slice(0,80),body,tags:[]};})};
 await mkdir(dirname(cache),{recursive:true});await writeFile(cache,JSON.stringify(drafts),'utf8');}
 const fromPack=relative(resolve(o.rootDir),resolve(o.dir));
 const sourceRoot=o.sourceRoot??(fromPack==='..'||fromPack.startsWith('..'+sep)?process.cwd():o.rootDir);
 const codeRoot=relative(resolve(sourceRoot),resolve(o.dir)).replaceAll('\\','/');
 if(o.sourceRoot && (codeRoot==='..'||codeRoot.startsWith('../')))throw new Error('Code directory must be inside --source-root');
 const codePaths=[codeRoot==='..'||codeRoot.startsWith('../')?basename(resolve(o.dir))+'/**':codeRoot?codeRoot+'/**':'**'];
 const nodes:LogicNode[]=[],rules:RuleInput[]=[],seen=new Set<string>();
 for(const draft of drafts.cards){const body=sanitizeBusinessText(draft.body,extracted.identifiers)||'业务规则待确认。',title=sanitizeBusinessText(draft.title,extracted.identifiers)||'业务规则草稿';if(seen.has(body))continue;seen.add(body);
 const id='CODE-'+createHash('sha256').update(JSON.stringify([resolve(o.dir),o.layer,o.tags,body])).digest('hex').slice(0,20);
 const tags=[...new Set([...o.tags,...draft.tags].map(tag=>tag.trim()).filter(Boolean))];
 const front=LogicNodeFrontmatterSchema.parse({id,layer:o.layer,title,status:'DRAFT',tags,code_paths:codePaths,
 provenance:{source:codeRoot&&codeRoot!=='..'&&!codeRoot.startsWith('../')?codeRoot:basename(resolve(o.dir)),method:'code',created_at:new Date().toISOString()}});
 if(o.outDir){const filePath=join(o.outDir,o.layer,id+'.md');await mkdir(dirname(filePath),{recursive:true});await writeFile(filePath,'---\n'+stringify(front)+'---\n\n'+body+'\n','utf8');nodes.push({...front,body,filePath});}else rules.push({...front,body});}
 if(o.tagMapOut){await mkdir(dirname(o.tagMapOut),{recursive:true});await writeFile(o.tagMapOut,'# DRAFT: review before use\n'+stringify({mappings:[{pattern:'**/*',tags:o.tags}],always_include_tags:['global_style']}),'utf8');}return o.outDir?nodes:importMinedRules(o.rootDir,rules,o.dbPath);
}

