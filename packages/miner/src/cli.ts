#!/usr/bin/env node
import {parseArgs} from 'node:util';
import {resolve,join} from 'node:path';
import {lintKnowledgeBase,LogicIndexEngine,SqliteIndexStore,RuleWorkspace,indexPath} from '@logic-index/core';
import {mineCode} from './code-miner.js';
import {mineDocument} from './doc-miner.js';
async function main(){
 const command=process.argv[2];const allowed:Record<string,string[]>= {'mine:code':['dir','tags','layer','root','source-root','tag-map','out','db'],'mine:doc':['file','layer','tags','root','source','db'],lint:['root'],build:['root','db']};
 if(!command||!allowed[command])throw new Error('Usage: logic-index <mine:code|mine:doc|lint|build> [options]');
 const {values}=parseArgs({args:process.argv.slice(3),options:Object.fromEntries(allowed[command].map(name=>[name,{type:'string' as const}])),strict:true,allowPositionals:false});
 const required=(name:string)=>{const value=values[name];if(!value?.trim())throw new Error(`Missing --${name}`);return value;};
 const rootDir=resolve(values.root??process.cwd()),tags=values.tags?.split(',').map(t=>t.trim()).filter(Boolean)??[];
 if(command==='mine:code'){required('tags');console.log(JSON.stringify(await mineCode({dir:resolve(required('dir')),tags,layer:required('layer'),rootDir,sourceRoot:values['source-root'],dbPath:values.db,tagMapOut:values['tag-map']?resolve(values['tag-map']):undefined,outDir:values.out?resolve(values.out):undefined})));}
 else if(command==='mine:doc')console.log(JSON.stringify(await mineDocument({filePath:resolve(required('file')),layer:required('layer'),rootDir,tags,dbPath:values.db,sourceName:values.source})));
 else if(command==='lint'){const result=await lintKnowledgeBase(rootDir);console.log(JSON.stringify(result,null,2));if(!result.valid)process.exitCode=1;}
 else {const engine=new LogicIndexEngine(rootDir,new SqliteIndexStore(indexPath(rootDir,values.db)));try{const manifest=await new RuleWorkspace(engine).rebuild();console.log(JSON.stringify({nodes:manifest.length,manifest:join(rootDir,'generated','manifest.json')}));}finally{engine.close();}}
}
main().catch(e=>{console.error(e instanceof Error?e.message:String(e));process.exitCode=1;});
