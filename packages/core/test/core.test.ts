import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {LogicIndexEngine,SqliteIndexStore,LayersConfigFileSchema,LogicNodeFrontmatterSchema,saveLayersConfig,saveNode,loadNodes,RuleWorkspace,writeNode,normalizeRule,lintKnowledgeBase,loadModelConfig,saveModelConfig,ModelConfigSchema,EmbeddingClient,cosineSimilarity,writeData,parseRuleMarkdown} from '../src/index.js';

async function fixture(t:{after:(fn:()=>Promise<void>)=>void}){
 const root=await mkdtemp(join(tmpdir(),'logic-index-'));const engine=new LogicIndexEngine(root);t.after(async()=>{engine.close();await rm(root,{recursive:true,force:true});});
 const config=LayersConfigFileSchema.parse({version:'1',layers:[{id:'base',name:'Baseline',mode:'BASELINE',description:''},{id:'advice',name:'Advice',mode:'ADVISORY',description:''}]});
 const workspace=new RuleWorkspace(engine);
 await workspace.configure(config);
 const input=(id:string,extra:Record<string,unknown>={})=>({
  ...LogicNodeFrontmatterSchema.parse({id,layer:'base',title:id,status:'ACTIVE',...extra}),
  body:String(extra.body??'Body '+id),
 });
 function add(id:string,extra:Record<string,unknown>={}){
  const node=normalizeRule(input(id,extra));
  if(node.status==='DRAFT')engine.store.commit([],[{id,node}]);
  else engine.store.commit([{id,node}],[]);
  return node;
 }
 return {root,engine,add,input,config};
}

test('published search loads only selected cards and keeps scoped relationships', async t => {
 const {engine,add}=await fixture(t);
 add('match',{body:'refund eligibility',tags:['billing'],code_paths:['src/refund/**'],
  relations:{depends_on:['dependency','outside'],conflicts_with:[]}});
 add('dependency');
 add('outside',{layer:'advice',body:'refund eligibility',tags:['global','billing']});
 add('incoming',{relations:{depends_on:[],conflicts_with:['match']}});
 add('global',{tags:['global']});
 add('draft',{status:'DRAFT',body:'refund eligibility',tags:['billing']});
 t.mock.method(engine.store,'getNodes',()=>{throw new Error('Search must not load the entire rule table');});

 const result=await engine.searchRules({query:'refund',tags:['billing'],layers:['base'],limit:1});
 assert.deepEqual(result.nodes.map(node=>node.id),['match','global','dependency','incoming']);
 assert.deepEqual(result.nodes[0].relations.depends_on,['dependency']);
 assert.deepEqual(result.conflicts.map(conflict=>conflict.nodes.map(node=>node.id)),[['incoming','match']]);
 assert.deepEqual((await engine.searchRules({code_paths:['src/refund/index.ts'],limit:1})).nodes[0].id,'match');
 assert.deepEqual(engine.getRules(['match'],false).nodes.map(node=>node.id),['match']);
 assert.deepEqual((await engine.lookupByTags({tags:['billing'],includeGlobal:false})).map(node=>node.id),['match','outside']);
});

test('older rule constraints and applicability remain searchable in the body',async t=>{
 const {root,engine,add}=await fixture(t);
 const previous=add('old-rule',{body:'Retain the original body.'});
 const oldRow={...previous,invariants:['Approval limit must hold.'],context_match:{expense_type:['travel','training']},
  alternatives:['Propose a new process.'],summary:'Obsolete summary'};
 const store=engine.store as SqliteIndexStore;
 store.db.prepare('UPDATE nodes SET data=? WHERE id=?').run(JSON.stringify(oldRow),previous.id);
 await new RuleWorkspace(engine).rebuild();
 const [rule]=(await engine.searchRules({query:'travel'})).nodes;
 assert.equal(rule.id,previous.id);
 assert.match(rule.body,/expense_type：travel 或 training/);
 assert.match(rule.body,/Approval limit must hold/);
 assert.match(rule.body,/Retain the original body/);
 for(const field of ['context_match','invariants','alternatives','summary'])assert.equal(Object.hasOwn(rule,field),false);
 assert.equal((await engine.searchRules({query:'Obsolete'})).nodes.length,0);
 const persisted=store.db.prepare('SELECT data FROM nodes WHERE id=?').get(previous.id);
 assert.equal(JSON.parse(persisted!.data as string).body,rule.body);
 const legacyFile=join(root,'legacy.md');
 await writeData(legacyFile,'---\nid: old-file\nlayer: base\ntitle: Older format\nlevel: INVARIANT\nstatus: ACTIVE\ninvariants: [Pay first.]\n---\n\nPay first.\n');
 const { loadNode }=await import('../src/index.js');
 const legacy = await loadNode(legacyFile);
 assert.equal(legacy.body,'Pay first.');
 assert.deepEqual(legacy.tags,['invariant']);
 assert.equal(Object.hasOwn(legacy,'level'),false);
});

test('opening a legacy database migrates rule categories and indexes only published tags', async t => {
 const {root,input,config}=await fixture(t);
 const path=join(root,'legacy.sqlite');
 const published={...input('published',{tags:['billing','style']}),level:'STYLE'};
 const draft={...input('revision',{status:'DRAFT'}),level:'GUIDANCE'};
 const legacyConfig={...config,layers:[
  {...config.layers[1],priority:999,audience:['business'],require_citation:true,enable_tag_lookup:false},
  {...config.layers[0],priority:1},
 ]};
 const old=new SqliteIndexStore(path);
 try {
  old.db.prepare('INSERT INTO nodes VALUES(?,?,?)').run(published.id,JSON.stringify(published),Buffer.from(new Float32Array([1,0]).buffer));
  old.db.prepare('INSERT INTO rule_drafts VALUES(?,?)').run(draft.id,JSON.stringify(draft));
  old.db.prepare("INSERT INTO index_metadata VALUES('rule_config',?)").run(JSON.stringify(legacyConfig));
 } finally {
  old.close();
 }

 for(let open=0;open<2;open++){
  const store=new SqliteIndexStore(path);
  try {
   const engine=new LogicIndexEngine(root,store);
   const layers=await engine.listLayers();
   assert.deepEqual(layers.map(layer=>layer.mode),['BASELINE','ADVISORY']);
   assert.ok(layers.every(layer=>!Object.hasOwn(layer,'priority')));
   for (const field of ['audience','require_citation','enable_tag_lookup']) {
    assert.ok(layers.every(layer=>!Object.hasOwn(layer,field)));
   }
   assert.deepEqual(store.getNodes()[0].tags,['billing','style']);
   assert.deepEqual(store.getDrafts()[0].tags,['guidance']);
   assert.ok(store.getNodes().concat(store.getDrafts()).every(node=>!Object.hasOwn(node,'level')));
   assert.deepEqual(store.lookupTags(['style']),[published.id]);
   assert.deepEqual(store.lookupTags(['guidance']),[]);
   assert.deepEqual(store.search('style'),[published.id]);
   assert.deepEqual(store.vectorSearch(new Float32Array([1,0])),[published.id]);
  } finally {
   store.close();
  }
 }
});
test('permissive tags, statuses, global injection and limit',async t=>{const {engine,add}=await fixture(t);await add('a',{tags:['billing']});await add('b',{tags:['other']});await add('style',{tags:['global_style']});await add('draft',{status:'DRAFT'});await add('old',{status:'DEPRECATED',tags:['global']});await engine.rebuildFromWorkspace();for(const tags of [undefined,[],['billing']])assert.equal((await engine.queryNodesWithContext({tags})).nodes.length,3);assert.equal((await engine.queryNodesWithContext({includeDrafts:true})).nodes.length,4);assert.deepEqual((await engine.queryNodesWithContext({tags:['billing'],limit:1})).nodes.map(n=>n.id),['a','style']);await assert.rejects(engine.queryNodesWithContext({limit:-1}));});
test('one hop only and structured conflicts include both layer modes',async t=>{const {engine,add}=await fixture(t);await add('a',{tags:['hit'],relations:{depends_on:['b'],conflicts_with:['policy']}});await add('b',{relations:{depends_on:['c']}});await add('c');await add('policy',{layer:'advice',citation:{source:'Law',clause:'1'}});await engine.rebuildFromWorkspace();const r=await engine.queryNodesWithContext({tags:['hit'],limit:1});assert.deepEqual(r.nodes.map(n=>n.id),['a','b','policy']);assert.equal(r.conflicts.length,1);assert.deepEqual(r.conflicts[0].layers.map(l=>l.mode),['BASELINE','ADVISORY']);assert.deepEqual(Object.keys(r.conflicts[0]).sort(),['layers','nodes']);assert.equal(r.conflicts[0].nodes[1].body,'Body policy');});
test('Chinese FTS ranks relevant cards and handles punctuation safely',async t=>{const {engine,add}=await fixture(t);await add('unrelated',{body:'系统展示样式'});await add('invoice',{title:'资金开票规则',body:'开票主体必须与收款主体一致'});await engine.rebuildFromWorkspace();assert.equal(engine.store.search('开票')[0],'invoice');assert.equal((await engine.queryNodesWithContext({query:'开票',limit:1})).nodes[0].id,'invoice');assert.deepEqual(engine.store.search('" * OR ()'),[]);assert.equal(engine.store.search('票')[0],'invoice');});
test('tag lookup includes all layers and honors includeGlobal',async t=>{const {engine,add}=await fixture(t);await add('a',{tags:['billing']});await add('style',{tags:['global_style']});await add('scoped',{tags:['billing'],body:'适用于境内订单。'});await add('policy',{layer:'advice',tags:['billing'],citation:{source:'Law',clause:'1'}});await engine.rebuildFromWorkspace();assert.deepEqual((await engine.lookupByTags({tags:['billing']})).map(n=>n.id),['a','policy','scoped','style']);assert.equal((await engine.lookupByTags({tags:['billing'],includeGlobal:false})).length,3);assert.deepEqual(await engine.lookupByTags({tags:[],includeGlobal:false}),[]);});
test('initialization ignores rule files, and rebuilding uses persisted SQLite versions',async t=>{
 const {root,input}=await fixture(t);
 const ignored=await saveNode(root,input('file-rule'));
 await writeNode(join(root,'drafts/base/file-rule.md'),{...ignored,status:'DRAFT',body:'File draft'});
 await writeData(join(root,'layers.config.yaml'),'malformed: [');
 const path=join(root,'index.sqlite');
 const store=new SqliteIndexStore(path);
 const dbEngine=new LogicIndexEngine(root,store);
 const workspace=new RuleWorkspace(dbEngine);
 await workspace.initialize();
 assert.deepEqual(workspace.list(),[]);
 assert.deepEqual(workspace.getConfig().layers.map(layer=>layer.id),['business-baseline']);
 const rule=input('db-rule',{layer:'business-baseline',body:'Published body'});
 await workspace.save(rule,true);
 await workspace.setStatus(rule.id,'ACTIVE');
 await workspace.save({...rule,body:'Revision pending'},false);
 store.close();

 const reopened=new LogicIndexEngine(root,new SqliteIndexStore(path));
 try {
 const rules=new RuleWorkspace(reopened);
 await rules.initialize();
 await rules.rebuild();
 assert.deepEqual(rules.list().map(({id,status,body})=>({id,status,body})),[
  {id:'db-rule',status:'DRAFT',body:'Revision pending'},
 ]);
 assert.equal(reopened.getRules([rule.id]).nodes[0].body,'Published body');
 const manifest=JSON.parse(await readFile(join(root,'generated/manifest.json'),'utf8'));
 assert.deepEqual(Object.keys(manifest[0]).sort(),['code_paths','id','layer','tags','title']);
 assert.equal(manifest[0].id,rule.id);
 await rules.setStatus(rule.id,'ACTIVE');
 assert.equal(reopened.getRules([rule.id]).nodes[0].body,'Revision pending');
 assert.deepEqual(reopened.store.getDrafts(),[]);
 await assert.rejects(readFile(join(root,'nodes/business-baseline/db-rule.md')),{code:'ENOENT'});
 } finally {
  reopened.close();
 }
});

test('initialization does not adopt rule rows without a rule configuration',async t=>{
 const {root,input}=await fixture(t);
 const store=new SqliteIndexStore(join(root,'unconfigured.sqlite'));
 try {
 const node=normalizeRule(input('unconfigured'));
 store.commit([{id:node.id,node}],[]);
 const workspace=new RuleWorkspace({rootDir:root,store});
 await assert.rejects(workspace.initialize(),/Use an empty database path/);
 assert.equal(store.getConfig(),undefined);
 assert.deepEqual(store.getNodes(),[node]);
 } finally {
  store.close();
 }
});
test('linter aggregates schemas, IDs, relation targets, layers and cycles',async t=>{const {root,input,config}=await fixture(t);await saveLayersConfig(root,config);const add=(id:string,extra:Record<string,unknown>={})=>saveNode(root,input(id,extra));await add('a',{relations:{depends_on:['b'],conflicts_with:['missing']}});await add('b',{relations:{depends_on:['a']}});await add('policy',{layer:'advice'});await copyFile(join(root,'nodes/base/a.md'),join(root,'nodes/base/duplicate.md'));await add('unknown',{layer:'unknown'});await writeData(join(root,'nodes/base/bad.md'),'---\nid: 42\n---\n');const r=await lintKnowledgeBase(root);for(const code of ['SCHEMA','DUPLICATE_ID','RELATION_TARGET','UNKNOWN_LAYER','CYCLE'])assert.ok(r.errors.some(e=>e.code===code),code);await writeData(join(root,'layers.config.yaml'),'layers: []');assert.ok((await lintKnowledgeBase(root)).errors.some(e=>e.code==='CONFIG'));});
test('provided example validates and loads without modifying it',async()=>{const root=resolve('../../examples/LogicIndexEngine');assert.equal((await lintKnowledgeBase(root)).valid,true);assert.equal((await loadNodes(root)).length,2);});
test('rule Markdown accepts Windows line endings with or without a UTF-8 BOM', async () => {
 const path = resolve('../../examples/LogicIndexEngine/nodes/business-baseline/NODE-001.md');
 const markdown = (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
 const windowsMarkdown = markdown.replaceAll('\n', '\r\n');
 const expected = parseRuleMarkdown(markdown);
 expected.body = expected.body.replaceAll('\n', '\r\n');
 assert.deepEqual(parseRuleMarkdown(windowsMarkdown), expected);
 assert.deepEqual(parseRuleMarkdown('\uFEFF' + windowsMarkdown), expected);
});
test('config persistence and disabled embedding fallback',async t=>{const {root}=await fixture(t);const config=await loadModelConfig(root);assert.equal(config.enabled,false);assert.equal(await new EmbeddingClient(config).embed('test'),null);await saveModelConfig(root,{...config,chatModel:'chat'});assert.equal((await loadModelConfig(root)).chatModel,'chat');assert.equal(cosineSimilarity(new Float32Array([1,0]),new Float32Array([2,0])),1);assert.equal(cosineSimilarity(new Float32Array([0]),new Float32Array([0])),0);assert.throws(()=>cosineSimilarity(new Float32Array(1),new Float32Array(2)));});
test('embedding HTTP client and indexed vector recall',async t=>{const requests:unknown[]=[];const server=createServer(async(req,res)=>{let body='';for await(const part of req)body+=part;requests.push(JSON.parse(body));res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:[{embedding:body.includes('semantic')?[0,1]:[1,0]}]}));});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>((r,j)=>server.close(e=>e?j(e):r())));const address=server.address();assert.ok(address&&typeof address!=='string');const config=ModelConfigSchema.parse({enabled:true,baseUrl:`http://127.0.0.1:${address.port}/v1`,embeddingModel:'model'});const {root,engine,add}=await fixture(t);await saveModelConfig(root,config);await add('a');await add('z',{body:'semantic'});await engine.rebuildFromWorkspace();assert.equal(engine.store.vectorSearch(new Float32Array([0,1]))[0],'z');assert.equal((await new EmbeddingClient(config).embed('semantic'))?.[1],1);assert.ok(requests.length>=3);});

