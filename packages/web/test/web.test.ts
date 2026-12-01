import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,cp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createWebAdminServer} from '../src/server.js';
test('web admin integration',async()=>{
 const root=await mkdtemp(join(tmpdir(),'logic-web-'));await cp(fileURLToPath(new URL('../../../../examples/association-business/',import.meta.url)),root,{recursive:true});
 const server=await createWebAdminServer({rootDir:root,port:0});const address=server.address();assert(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}`;
 const request=async(path:string,method='GET',data?:unknown,status=200)=>{const r=await fetch(base+'/api'+path,{method,...(data instanceof FormData?{body:data}:data===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});const v:any=await r.json();assert.equal(r.status,status,JSON.stringify(v));return v;};
 try{
 const page=await fetch(base);assert.equal(page.status,200);assert.match(await page.text(),/Logic Index/);
 assert.equal((await fetch(base+'/app.js')).status,200);assert.equal((await fetch(base+'/%2e%2e%2fpackage.json')).status,404);
 const layers=await request('/config/layers');await request('/config/layers','PUT',layers);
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
 const override=await request('/overrides','POST',{rule_id:'WEB-TEST',target_context:{region:'local'},reason:'测试特例',approved_by:'审核员'},201);assert((await request('/overrides')).some((o:{id:string})=>o.id===override.id));
 const result=await request('/query','POST',{tags:['web_test'],context:{region:'local'}});assert(result.nodes.some((n:{id:string;isOverridden:boolean})=>n.id==='WEB-TEST'&&n.isOverridden));assert(Array.isArray(await request('/query','POST',{mode:'lookupByTags',tags:['web_test']})));
 await request('/overrides/'+override.id,'DELETE');assert(!(await request('/overrides')).some((o:{id:string})=>o.id===override.id));
 assert.equal((await request('/lint')).valid,true);assert.equal((await request('/index/rebuild','POST')).rebuilt,true);
 await request('/nodes/WEB-TEST','PUT',{relations:{depends_on:['MISSING-NODE'],conflicts_with:[]}});assert.equal((await request('/lint')).valid,false);await request('/index/rebuild','POST',undefined,400);assert.equal((await request('/health')).ok,true);await request('/nodes/WEB-TEST','PUT',{relations:{depends_on:[],conflicts_with:[]}});
 await request('/nodes/WEB-TEST','DELETE');await request('/nodes/WEB-TEST','GET',undefined,404);
 }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));await rm(root,{recursive:true,force:true});}
});


