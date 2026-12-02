import {basename,dirname} from 'node:path';
import {loadLayersConfig} from './config.js';
import {nodeFiles,loadNode} from './loader.js';
import type {LogicNode} from './types.js';
export interface LintIssue {code:string;message:string;filePath?:string}
export async function lintKnowledgeBase(root:string, publishedOnly=false){
 const errors:LintIssue[]=[];let config;
 try{config=await loadLayersConfig(root);}catch(e){errors.push({code:'CONFIG',message:String(e)});}
 const nodes:LogicNode[]=[];
 for(const file of await nodeFiles(root)){try{const n=await loadNode(file);nodes.push(n);if(basename(dirname(file))!==n.layer)errors.push({code:'LAYER_PATH',message:`${n.id}: layer directory mismatch`,filePath:file});}catch(e){errors.push({code:'SCHEMA',message:String(e),filePath:file});}}
 const ids=new Map<string,LogicNode>();
 for(const n of nodes){if(ids.has(n.id))errors.push({code:'DUPLICATE_ID',message:`Duplicate ID ${n.id}`});ids.set(n.id,n);if(config){const l=config.layers.find(l=>l.id===n.layer);if(!l)errors.push({code:'UNKNOWN_LAYER',message:`${n.id}: unknown layer`});if((!publishedOnly||n.status==='ACTIVE')&&l?.require_citation&&(!n.citation.source.trim()||!n.citation.clause.trim()))errors.push({code:'CITATION',message:`${n.id}: citation.source and citation.clause required`});}}
 const checked=publishedOnly?nodes.filter(n=>n.status==='ACTIVE'):nodes;
 for(const n of checked)for(const id of [...n.relations.depends_on,...n.relations.conflicts_with])if(!ids.has(id))errors.push({code:'RELATION_TARGET',message:`${n.id}: missing target ${id}`});
 const checkedIds=new Set(checked.map(n=>n.id));
 const visited=new Set<string>(),visiting=new Set<string>();
 function visit(id:string){if(visiting.has(id)){errors.push({code:'CYCLE',message:`depends_on cycle at ${id}`});return;}if(visited.has(id))return;visiting.add(id);for(const t of ids.get(id)?.relations.depends_on??[])if(checkedIds.has(t))visit(t);visiting.delete(id);visited.add(id);}
 for(const id of checkedIds)visit(id);
 return {valid:errors.length===0,errors};
}
