import {readFile,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {optionalFiles,writeData} from './config.js';
import {OverrideRecordSchema,SafeIdSchema,type OverrideRecord,type Context} from './types.js';
export function matchesContext(required:Context,context:Context={}){return Object.entries(required).every(([key,value])=>{const actual=context[key];return actual!==undefined&&(Array.isArray(value)?value:[value]).some(v=>(Array.isArray(actual)?actual:[actual]).includes(v));});}
export function matchingOverrides(records:OverrideRecord[],o:{rule_id?:string;ref_id?:string;target_context?:Context;now?:Date}={}){return records.filter(r=>(!r.expires_at||Date.parse(r.expires_at)>(o.now??new Date()).getTime())&&(!o.rule_id||r.rule_id===o.rule_id)&&(!r.ref_id||r.ref_id===o.ref_id)&&matchesContext(r.target_context,o.target_context));}
export async function loadOverrides(root:string){return Promise.all((await optionalFiles(join(root,'overrides'))).filter(f=>f.endsWith('.json')).map(async f=>OverrideRecordSchema.parse(JSON.parse(await readFile(join(root,'overrides',f),'utf8')))));}
export async function saveOverride(root:string,input:OverrideRecord){const o=OverrideRecordSchema.parse(input);await writeData(join(root,'overrides',o.id+'.json'),JSON.stringify(o,null,2)+'\n');return o;}
export async function deleteOverride(root:string,id:string){try{await unlink(join(root,'overrides',SafeIdSchema.parse(id)+'.json'));return true;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}}
