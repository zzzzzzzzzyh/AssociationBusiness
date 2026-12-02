import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,cp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createWebAdminServer} from '../src/server.js';
test('web admin integration',async()=>{
 const root=await mkdtemp(join(tmpdir(),'logic-web-'));await cp(fileURLToPath(new URL('../../../../examples/LogicIndexEngine/',import.meta.url)),root,{recursive:true});
 const server=await createWebAdminServer({rootDir:root,port:0});const address=server.address();assert(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}`;
 const request=async(path:string,method='GET',data?:unknown,status=200)=>{const r=await fetch(base+'/api'+path,{method,...(data instanceof FormData?{body:data}:data===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});const v:any=await r.json();assert.equal(r.status,status,JSON.stringify(v));return v;};
 try{
 const page=await fetch(base);assert.equal(page.status,200);assert.match(await page.text(),/Logic Index/);
 assert.equal((await fetch(base+'/app.js')).status,200);assert.equal((await fetch(base+'/%2e%2e%2fpackage.json')).status,404);
 const layers=await request('/config/layers');assert.deepEqual(await request('/nodes'),[]);
 const {loadLayersConfig}=await import('@logic-index/core');await request('/config/layers','PUT',{...layers,layers:(await loadLayersConfig(root)).layers});
 await request('/config/model','PUT',{apiKey:'secret',enabled:false});assert.equal((await request('/config/model')).apiKey,'********');await request('/config/model','PUT',{chatModel:'test'});await request('/config/model','PUT',{apiKey:'********'});
 const {loadModelConfig}=await import('@logic-index/core');assert.equal((await loadModelConfig(root)).apiKey,'secret');
 await request('/config/contexts','POST',{name:'web-test',profile:{region:'local'}},201);assert((await request('/config/contexts')).some((p:{name:string})=>p.name==='web-test'));
 const node={id:'WEB-TEST',layer:'business-baseline',title:'测试规则',status:'DRAFT',level:'INVARIANT',tags:['web_test'],body:'业务规则正文',invariants:['应保持一致']};await request('/nodes','POST',node,201);await request('/nodes','POST',node,409);
 await request('/nodes/WEB-TEST','PUT',{title:'修改后的规则',body:'更新内容'});assert.equal((await request('/nodes/WEB-TEST')).title,'修改后的规则');assert.equal((await request('/nodes?status=DRAFT&tag=web_test')).length,1);
 await request('/nodes/WEB-TEST/status','PATCH',{status:'ACTIVE'});assert.equal((await request('/nodes/WEB-TEST')).status,'ACTIVE');
 const content='第一条 入会条件\n申请人应提交完整申请资料。\n第二条 审批要求\n应由负责人审核后批准。';
 const mined=await request('/miner/upload','POST',{filename:'政策.md',contentBase64:Buffer.from(content).toString('base64'),layer:'policy-advisory',tags:['policy']},201);assert(mined.nodes.length>=2);assert(mined.nodes.every((n:{status:string})=>n.status==='DRAFT'));
 const form=new FormData();form.append('file',new Blob([content]),'规定.md');form.append('layer','policy-advisory');form.append('tags','["policy"]');const multipart=await request('/miner/upload','POST',form,201);assert(multipart.nodes.length>=2);
 await request('/miner/upload','POST',{filename:'../bad.md',contentBase64:'YWJj',layer:'policy-advisory'},400);
 const result=await request('/query','POST',{tags:['web_test'],context:{region:'local'}});assert(result.nodes.some((n:{id:string})=>n.id==='WEB-TEST'));assert(Array.isArray(await request('/query','POST',{mode:'lookupByTags',tags:['web_test']})));
 assert.equal((await request('/lint')).valid,true);assert.equal((await request('/index/rebuild','POST')).rebuilt,true);
 await request('/nodes/WEB-TEST','PUT',{relations:{depends_on:['MISSING-NODE'],conflicts_with:[]}});await request('/nodes/WEB-TEST/status','PATCH',{status:'ACTIVE'},400);assert.equal((await request('/nodes/WEB-TEST')).status,'DRAFT');assert.equal((await request('/health')).ok,true);await request('/nodes/WEB-TEST','PUT',{relations:{depends_on:[],conflicts_with:[]}});
 await request('/nodes/WEB-TEST','DELETE');await request('/nodes/WEB-TEST','GET',undefined,404);
 }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));await rm(root,{recursive:true,force:true});}
});



test('structured Markdown and ZIP exchange preserve rule IDs and follow target review policy', async t => {
 const { ruleMarkdown, parseRuleMarkdown } = await import('@logic-index/core');
 const start = async () => {
  const root = await mkdtemp(join(tmpdir(), 'logic-exchange-'));
  const server = await createWebAdminServer({ rootDir: root, port: 0 });
  t.after(async () => {
   await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
   await rm(root, { recursive: true, force: true });
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api`;
  async function json(path: string, method = 'GET', data?: unknown, expected = 200) {
   const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
   const result = await response.json() as any;
   assert.equal(response.status, expected, JSON.stringify(result));
   return result;
  }
  async function upload(filename: string, body: string | ArrayBuffer, expected = 200) {
   const response = await fetch(base + '/rules/import?' + new URLSearchParams({ filename }), { method: 'POST', body });
   const result = await response.json() as any;
   assert.equal(response.status, expected, JSON.stringify(result));
   return result;
  }
  return { root, base, json, upload };
 };
 const source = await start();
 const target = await start();
 const config = await source.json('/config/layers');
 config.layers.push({ id: 'payment', name: 'Payment', mode: 'BASELINE', priority: 300, require_review: false, require_citation: true });
 await source.json('/config/layers', 'PUT', config);
 const rule = await source.json('/nodes', 'POST', {
  id: 'P-1', layer: 'payment', title: 'Payment', level: 'INVARIANT', status: 'ACTIVE',
  body: 'payment-original', citation: { source: 'Manual', clause: '1', quote: '原文\r\n引文\r\n' },
 }, 201);
 const dependent = await source.json('/nodes', 'POST', {
  ...rule, id: 'P-2', title: 'Reconcile', body: 'Reconcile after payment', relations: { depends_on: ['P-1'] },
 }, 201);
 assert.equal(dependent.status, 'ACTIVE');
 assert.equal((await source.json('/nodes/P-1', 'PUT', { body: 'payment-pending', status: 'DRAFT' })).status, 'DRAFT');
 const one = await fetch(source.base + '/rules/export/P-1');
 assert.match(one.headers.get('content-disposition')!, /P-1.md/);
 assert.equal(parseRuleMarkdown(await one.text()).body, 'payment-pending');
 const pack = await fetch(source.base + '/rules/export');
 assert.equal(pack.headers.get('content-type'), 'application/zip');
 const bytes = await pack.arrayBuffer();
 await target.upload('incomplete.zip', bytes.slice(0, -1), 400);
 assert.deepEqual(await target.json('/nodes'), []);
 const imported = await target.upload('rules.zip', bytes);
 assert.deepEqual(imported, { created: 2, revised: 0, skipped: 0, pending: 2, published: 0 });
 const restored = await target.json('/nodes/P-1');
 assert.equal(restored.body, 'payment-original');
 assert.equal(restored.citation.quote, rule.citation.quote);
 assert.equal(restored.status, 'DRAFT');
 assert.deepEqual((await target.json('/nodes/P-2')).relations.depends_on, ['P-1']);
 assert.equal((await target.upload('rules.zip', bytes)).skipped, 2);
 assert.equal((await target.json('/query', 'POST', { query: 'payment' })).nodes.length, 0);
 await target.json('/nodes/P-1/status', 'PATCH', { status: 'ACTIVE' });
 const changed = ruleMarkdown({ ...restored, status: 'ACTIVE', title: 'Changed', body: 'replacement', summary: undefined });
 assert.equal((await target.upload('P-1.md', changed)).revised, 1);
 assert.equal((await target.upload('P-1.md', changed)).skipped, 1);
 assert.equal((await target.json('/query', 'POST', { query: 'payment' })).nodes[0].body, 'payment-original');
 await target.upload('bad.md', ruleMarkdown({ ...restored, id: 'BAD', relations: { depends_on: ['MISSING'], conflicts_with: [] } }), 400);
 await target.json('/nodes/BAD', 'GET', undefined, 404);
 await target.json('/nodes/P-1/status', 'PATCH', { status: 'ACTIVE' });
 assert.equal((await target.json('/query', 'POST', { query: 'replacement' })).nodes[0].body, 'replacement');
 // A regular source document is accepted by the Miner endpoint, but not by rule exchange.
 await target.upload('policy.md', '# Ordinary document\nText', 400);
 const targetConfig = await target.json('/config/layers');
 targetConfig.layers.find((layer: {id:string})=>layer.id==='payment').require_review=false;
 await target.json('/config/layers','PUT',targetConfig);
 await target.json('/config/model', 'PUT', { enabled: true, baseUrl: 'http://127.0.0.1:1/v1', embeddingModel: 'unreachable' });
 const direct = ruleMarkdown({ ...restored, id: 'P-3', body: 'Automatically published', tags: ['auto-import'] });
 assert.equal((await target.upload('P-3.md', direct)).published, 1);
 assert.equal((await target.json('/query','POST',{tags:['auto-import']})).nodes[0].status,'ACTIVE');

});
