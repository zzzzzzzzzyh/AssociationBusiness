import {basename,dirname} from 'node:path';
import {loadLayersConfig} from './config.js';
import {nodeFiles,loadNode} from './loader.js';
import type {LayersConfigFile,LogicNode} from './types.js';
export interface LintIssue {code:string;message:string;filePath?:string}
export async function lintKnowledgeBase(root:string, publishedOnly=false){
 const errors:LintIssue[]=[];let config;
 try{config=await loadLayersConfig(root);}catch(e){errors.push({code:'CONFIG',message:String(e)});}
 const nodes:LogicNode[]=[];
 for(const file of await nodeFiles(root)){try{const n=await loadNode(file);nodes.push(n);if(basename(dirname(file))!==n.layer)errors.push({code:'LAYER_PATH',message:`${n.id}: layer directory mismatch`,filePath:file});}catch(e){errors.push({code:'SCHEMA',message:String(e),filePath:file});}}
 const issues=validateRules(nodes,config,publishedOnly?(node=>node.status==='ACTIVE'):undefined);
 errors.push(...issues.errors);
 return {valid:errors.length===0,errors};
}

/** Validate a snapshot, or only selected roots and their dependency chains. */
export function validateRules(nodes: Iterable<LogicNode>, config?: LayersConfigFile, check: (node:LogicNode)=>boolean=()=>true, followAllDependencies=false) {
 const errors:LintIssue[]=[];
 const ids=new Map<string,LogicNode>();
 for(const n of nodes){
  if(ids.has(n.id))errors.push({code:'DUPLICATE_ID',message:`Duplicate ID ${n.id}`});
  ids.set(n.id,n);
  const layer=config?.layers.find(l=>l.id===n.layer);
  if(config&&!layer)errors.push({code:'UNKNOWN_LAYER',message:`${n.id}: unknown layer ${n.layer}`});
  if(check(n)&&layer?.require_citation&&(!n.citation.source.trim()||!n.citation.clause.trim()))errors.push({code:'CITATION',message:`${n.id}: citation.source and citation.clause required`});
 }
 for(const n of ids.values())if(check(n))for(const id of [...n.relations.depends_on,...n.relations.conflicts_with])if(!ids.has(id))errors.push({code:'RELATION_TARGET',message:`${n.id}: missing target ${id}`});
 const visited=new Set<string>(),visiting=new Set<string>();
 function visit(id:string){
  if(visiting.has(id)){errors.push({code:'CYCLE',message:`depends_on cycle at ${id}`});return;}
  if(visited.has(id))return;
  visiting.add(id);
  for(const target of ids.get(id)?.relations.depends_on??[])if(ids.has(target)&&(followAllDependencies||check(ids.get(target)!)))visit(target);
  visiting.delete(id);
  visited.add(id);
 }
 for(const n of ids.values())if(check(n))visit(n.id);
 return {valid:errors.length===0,errors};
}
