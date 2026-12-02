import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {LogicIndexEngine,SqliteIndexStore,LogicNodeFrontmatterSchema,saveLayersConfig,saveNode,loadNodes,RuleWorkspace,writeNode,lintKnowledgeBase,loadModelConfig,saveModelConfig,saveContextProfile,loadContextProfiles,ModelConfigSchema,EmbeddingClient,cosineSimilarity,writeData} from '../src/index.js';

async function fixture(t:{after:(fn:()=>Promise<void>)=>void}){
 const root=await mkdtemp(join(tmpdir(),'logic-index-'));const engine=new LogicIndexEngine(root);t.after(async()=>{engine.close();await rm(root,{recursive:true,force:true});});
 await saveLayersConfig(root,{version:'1',project:'test',layers:[{id:'base',name:'Baseline',priority:200,mode:'BASELINE',audience:['dev','business'],require_citation:false,enable_tag_lookup:true,description:''},{id:'advice',name:'Advice',priority:100,mode:'ADVISORY',audience:['business'],require_citation:true,enable_tag_lookup:false,description:''}]});
 async function add(id:string,extra:Record<string,unknown>={}){return saveNode(root,{...LogicNodeFrontmatterSchema.parse({id,layer:'base',title:id,level:'INVARIANT',status:'ACTIVE',...extra}),body:String(extra.body??'Body '+id)});}
 return {root,engine,add};
}
test('strict context requires every dimension, including on graph and global nodes',async t=>{const {engine,add}=await fixture(t);await add('open',{relations:{depends_on:['scoped']}});await add('scoped',{context_match:{region:['CN'],edition:['pro','team']},tags:['global_style']});await engine.rebuildFromWorkspace();assert.deepEqual((await engine.queryNodesWithContext()).nodes.map(n=>n.id),['open']);assert.equal((await engine.queryNodesWithContext({context:{region:'CN'}})).nodes.length,1);assert.equal((await engine.queryNodesWithContext({context:{region:'US',edition:'pro'}})).nodes.length,1);assert.equal((await engine.queryNodesWithContext({context:{region:'CN',edition:['free','pro']}})).nodes.length,2);});
test('permissive tags, statuses, global injection and limit',async t=>{const {engine,add}=await fixture(t);await add('a',{tags:['billing']});await add('b',{tags:['other']});await add('style',{tags:['global_style']});await add('draft',{status:'DRAFT'});await add('old',{status:'DEPRECATED',tags:['global']});await engine.rebuildFromWorkspace();for(const tags of [undefined,[],['billing']])assert.equal((await engine.queryNodesWithContext({tags})).nodes.length,3);assert.equal((await engine.queryNodesWithContext({includeDrafts:true})).nodes.length,4);assert.deepEqual((await engine.queryNodesWithContext({tags:['billing'],limit:1})).nodes.map(n=>n.id),['a','style']);await assert.rejects(engine.queryNodesWithContext({limit:-1}));});
test('one hop only and structured conflicts include both priorities and modes',async t=>{const {engine,add}=await fixture(t);await add('a',{tags:['hit'],relations:{depends_on:['b'],conflicts_with:['policy']}});await add('b',{relations:{depends_on:['c']}});await add('c');await add('policy',{layer:'advice',citation:{source:'Law',clause:'1'}});await engine.rebuildFromWorkspace();const r=await engine.queryNodesWithContext({tags:['hit'],limit:1});assert.deepEqual(r.nodes.map(n=>n.id),['a','b','policy']);assert.equal(r.conflicts.length,1);assert.deepEqual(r.conflicts[0].layers.map(l=>l.priority),[200,100]);assert.match(r.conflicts[0].suggestion,/priorities/);assert.equal(r.conflicts[0].nodes[1].body,'Body policy');});
test('Chinese FTS ranks relevant cards and handles punctuation safely',async t=>{const {engine,add}=await fixture(t);await add('unrelated',{body:'系统展示样式'});await add('invoice',{title:'资金开票规则',body:'开票主体必须与收款主体一致'});await engine.rebuildFromWorkspace();assert.equal(engine.store.search('开票')[0],'invoice');assert.equal((await engine.queryNodesWithContext({query:'开票',limit:1})).nodes[0].id,'invoice');assert.deepEqual(engine.store.search('" * OR ()'),[]);assert.equal(engine.store.search('票')[0],'invoice');});
test('tag lookup enforces opt-in layers, contexts and includeGlobal',async t=>{const {engine,add}=await fixture(t);await add('a',{tags:['billing']});await add('style',{tags:['global_style']});await add('scoped',{tags:['billing'],context_match:{region:['CN']}});await add('policy',{layer:'advice',tags:['billing'],citation:{source:'Law',clause:'1'}});await engine.rebuildFromWorkspace();assert.deepEqual((await engine.lookupByTags({tags:['billing']})).map(n=>n.id),['a','style']);assert.equal((await engine.lookupByTags({tags:['billing'],context:{region:'CN'},includeGlobal:false})).length,2);assert.deepEqual(await engine.lookupByTags({tags:[],includeGlobal:false}),[]);});
test('one-time migration preserves revisions, and rebuilding reads only SQLite',async t=>{
 const {root,engine,add}=await fixture(t);
 const legacy=await add('a',{tags:['billing'],body:'A useful summary'});
 await writeNode(join(root,'drafts/base/a.md'),{...legacy,status:'DRAFT',body:'Revision pending'});
 const path=join(root,'index.sqlite');
 const store=new SqliteIndexStore(path);
 store.commit([{id:'a',node:{...legacy,body:'Stale pre-migration index'}}],[]);
 const dbEngine=new LogicIndexEngine(root,store);
 const workspace=new RuleWorkspace(dbEngine);
 await workspace.initialize();
 const manifest=JSON.parse(await readFile(join(root,'generated/manifest.json'),'utf8'));
 assert.deepEqual(Object.keys(manifest[0]).sort(),['code_paths','id','layer','summary','tags','title']);
 assert.equal(manifest[0].summary,'A useful summary');
 assert.equal(workspace.list()[0].body,'Revision pending');
 assert.equal(dbEngine.getRules(['a']).nodes[0].body,'A useful summary');
 store.close();
 await rm(join(root,'nodes'),{recursive:true});
 await rm(join(root,'drafts'),{recursive:true});
 await rm(join(root,'layers.config.yaml'));
 const reopened=new LogicIndexEngine(root,new SqliteIndexStore(path));
 t.after(()=>reopened.close());
 const rules=new RuleWorkspace(reopened);
 await rules.initialize();
 assert.equal(rules.list()[0].status,'DRAFT');
 assert.equal(reopened.getRules(['a']).nodes[0].body,'A useful summary');
 await rules.setStatus('a','ACTIVE');
 await rules.rebuild();
 assert.equal(reopened.getRules(['a']).nodes[0].body,'Revision pending');
 assert.deepEqual(reopened.store.getDrafts(),[]);
 for(const dir of ['nodes','drafts'])await assert.rejects(readFile(join(root,dir,'base','a.md')),{code:'ENOENT'});
});
test('linter aggregates schemas, citation, IDs, relation targets, layers and cycles',async t=>{const {root,add}=await fixture(t);await add('a',{relations:{depends_on:['b'],conflicts_with:['missing']}});await add('b',{relations:{depends_on:['a']}});await add('policy',{layer:'advice'});await copyFile(join(root,'nodes/base/a.md'),join(root,'nodes/base/duplicate.md'));await add('unknown',{layer:'unknown'});await writeData(join(root,'nodes/base/bad.md'),'---\nid: 42\n---\n');const r=await lintKnowledgeBase(root);for(const code of ['SCHEMA','CITATION','DUPLICATE_ID','RELATION_TARGET','UNKNOWN_LAYER','CYCLE'])assert.ok(r.errors.some(e=>e.code===code),code);await writeData(join(root,'layers.config.yaml'),'layers: []');assert.ok((await lintKnowledgeBase(root)).errors.some(e=>e.code==='CONFIG'));});
test('provided example validates and loads without modifying it',async()=>{const root=resolve('../../examples/LogicIndexEngine');assert.equal((await lintKnowledgeBase(root)).valid,true);assert.equal((await loadNodes(root)).length,2);assert.equal((await loadContextProfiles(root))[0].profile.scope,'general');});
test('config persistence and disabled embedding fallback',async t=>{const {root}=await fixture(t);const config=await loadModelConfig(root);assert.equal(config.enabled,false);assert.equal(await new EmbeddingClient(config).embed('test'),null);await saveModelConfig(root,{...config,chatModel:'chat'});assert.equal((await loadModelConfig(root)).chatModel,'chat');await saveContextProfile(root,{name:'test',description:'',profile:{region:'CN'}});assert.equal((await loadContextProfiles(root))[0].profile.region,'CN');assert.equal(cosineSimilarity(new Float32Array([1,0]),new Float32Array([2,0])),1);assert.equal(cosineSimilarity(new Float32Array([0]),new Float32Array([0])),0);assert.throws(()=>cosineSimilarity(new Float32Array(1),new Float32Array(2)));});
test('embedding HTTP client and indexed vector recall',async t=>{const requests:unknown[]=[];const server=createServer(async(req,res)=>{let body='';for await(const part of req)body+=part;requests.push(JSON.parse(body));res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:[{embedding:body.includes('semantic')?[0,1]:[1,0]}]}));});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>((r,j)=>server.close(e=>e?j(e):r())));const address=server.address();assert.ok(address&&typeof address!=='string');const config=ModelConfigSchema.parse({enabled:true,baseUrl:`http://127.0.0.1:${address.port}/v1`,embeddingModel:'model'});const {root,engine,add}=await fixture(t);await saveModelConfig(root,config);await add('a');await add('z',{body:'semantic'});await engine.rebuildFromWorkspace();assert.equal(engine.store.vectorSearch(new Float32Array([0,1]))[0],'z');assert.equal((await new EmbeddingClient(config).embed('semantic'))?.[1],1);assert.ok(requests.length>=3);});

