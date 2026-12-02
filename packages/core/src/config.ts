import type {z} from 'zod';
import {readFile,writeFile,mkdir,readdir,rename,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join,dirname} from 'node:path';
import {parse,stringify} from 'yaml';
import {LayersConfigFileSchema,ContextProfileSchema,ModelConfigSchema,SafeIdSchema,type ContextProfile,type ModelConfig} from './types.js';
export async function optionalFiles(dir:string):Promise<string[]> {try{return (await readdir(dir)).sort();}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return [];throw e;}}
export async function writeData(path:string,data:string){await mkdir(dirname(path),{recursive:true});const temp=path+'.'+randomUUID()+'.tmp';
 try {
  await writeFile(temp,data,'utf8');
  await rename(temp,path);
 } finally {
  await rm(temp,{force:true});
 }}
export async function loadLayersConfig(root:string){return LayersConfigFileSchema.parse(parse(await readFile(join(root,'layers.config.yaml'),'utf8')));}
export async function saveLayersConfig(root:string,value:z.input<typeof LayersConfigFileSchema>){await writeData(join(root,'layers.config.yaml'),stringify(LayersConfigFileSchema.parse(value)));}
export async function loadContextProfiles(root:string){return Promise.all((await optionalFiles(join(root,'contexts'))).filter(f=>/\.ya?ml$/.test(f)).map(async f=>ContextProfileSchema.parse(parse(await readFile(join(root,'contexts',f),'utf8')))));}
export async function saveContextProfile(root:string,value:ContextProfile){const p=ContextProfileSchema.parse(value);await writeData(join(root,'contexts',SafeIdSchema.parse(p.name)+'.yaml'),stringify(p));}
export async function loadModelConfig(root:string):Promise<ModelConfig>{try{const d=JSON.parse(await readFile(join(root,'logic-index.config.json'),'utf8'));return ModelConfigSchema.parse(d.model??d);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return ModelConfigSchema.parse({});throw e;}}
export async function saveModelConfig(root:string,value:ModelConfig){await writeData(join(root,'logic-index.config.json'),JSON.stringify({model:ModelConfigSchema.parse(value)},null,2)+'\n');}
