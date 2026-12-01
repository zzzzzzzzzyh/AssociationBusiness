import {readFile,unlink} from 'node:fs/promises';
import {join,basename} from 'node:path';
import matter from 'gray-matter';
import {parse,stringify} from 'yaml';
import {optionalFiles,writeData} from './config.js';
import {LogicNodeFrontmatterSchema,type LogicNode,type LogicNodeFrontmatter} from './types.js';
export async function nodeFiles(root:string){const files:string[]=[];for(const layer of await optionalFiles(join(root,'nodes')))for(const f of await optionalFiles(join(root,'nodes',layer)))if(f.endsWith('.md'))files.push(join(root,'nodes',layer,f));return files;}
export async function loadNode(filePath:string):Promise<LogicNode>{const p=matter(await readFile(filePath,'utf8'),{engines:{yaml:s=>parse(s)}});const f=LogicNodeFrontmatterSchema.parse(p.data);return {...f,body:p.content.trim(),filePath,summary:f.summary??p.content.trim().replace(/\s+/g,' ').slice(0,200)};}
export async function loadNodes(root:string){return Promise.all((await nodeFiles(root)).map(loadNode));}
export async function saveNode(root:string,input:LogicNodeFrontmatter & {body:string}){const f=LogicNodeFrontmatterSchema.parse(input),existing=(await loadNodes(root)).find(n=>n.id===f.id);const path=join(root,'nodes',f.layer,existing?.layer===f.layer?basename(existing.filePath):f.id+'.md');await writeData(path,'---\n'+stringify(f)+'---\n\n'+input.body.trim()+'\n');if(existing&&existing.filePath!==path)await unlink(existing.filePath);return loadNode(path);}
export async function deleteNode(root:string,id:string){const n=(await loadNodes(root)).find(n=>n.id===id);if(!n)return false;await unlink(n.filePath);return true;}
export async function updateNodeStatus(root:string,id:string,status:LogicNode['status']){const n=(await loadNodes(root)).find(n=>n.id===id);if(!n)throw new Error(`Unknown node: ${id}`);return saveNode(root,{...n,status});}
