import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {loadNodes} from './loader.js';
import {loadLayersConfig,loadModelConfig,writeData} from './config.js';
import {lintKnowledgeBase} from './linter.js';
import {EmbeddingClient,cosineSimilarity} from './embedding.js';
import {ManifestEntrySchema,type LogicNode,type LayerConfig,type ManifestEntry} from './types.js';

/** Han unigrams support single-character searches; bigrams improve phrase precision. */
export function tokenizeSearch(text:string):string[]{const tokens:string[]=[];for(const part of text.toLowerCase().match(/[\p{Script=Han}]+|[\p{L}\p{N}_]+/gu)??[]){if(/\p{Script=Han}/u.test(part)){const chars=Array.from(part);tokens.push(...chars);for(let i=0;i<chars.length-1;i++)tokens.push(chars[i]+chars[i+1]);}else tokens.push(part);}return [...new Set(tokens)];}
export interface IndexStore {
 getNodes():LogicNode[];
 getLayers():LayerConfig[];
 readSnapshot<T>(read:()=>T):T;
 isReady():boolean;
 lookupTags(tags:string[]):string[];
 search(query:string):string[];
 vectorSearch(vector:Float32Array):string[];
 rebuildFromWorkspace(root:string):Promise<ManifestEntry[]>;
 close():void;
}
export class SqliteIndexStore implements IndexStore {
 readonly db:DatabaseSync;
 constructor(path=':memory:'){if(path!==':memory:')mkdirSync(dirname(path),{recursive:true});this.db=new DatabaseSync(path);this.db.exec('PRAGMA busy_timeout = 5000');this.db.exec(`
 CREATE TABLE IF NOT EXISTS index_metadata(key TEXT PRIMARY KEY,data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS nodes(id TEXT PRIMARY KEY,data TEXT NOT NULL,embedding BLOB);
 CREATE TABLE IF NOT EXISTS tag_mappings(tag TEXT NOT NULL,node_id TEXT NOT NULL,PRIMARY KEY(tag,node_id));
 CREATE TABLE IF NOT EXISTS node_relations(source TEXT NOT NULL,target TEXT NOT NULL,type TEXT NOT NULL,PRIMARY KEY(source,target,type));
 CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(id UNINDEXED,content);
 `);}
 isReady(){return Boolean(this.db.prepare("SELECT 1 FROM index_metadata WHERE key='layers'").get());}
 getLayers(){const row=this.db.prepare("SELECT data FROM index_metadata WHERE key='layers'").get();return row?JSON.parse(row.data as string) as LayerConfig[]:[];}
 readSnapshot<T>(read:()=>T):T{
  this.db.exec('BEGIN');
  try{const value=read();this.db.exec('COMMIT');return value;}
  catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 getNodes(){return this.db.prepare('SELECT data FROM nodes ORDER BY id').all().map(r=>JSON.parse(r.data as string) as LogicNode);}
 lookupTags(tags:string[]){if(!tags.length)return [];return this.db.prepare(`SELECT DISTINCT node_id FROM tag_mappings WHERE tag IN (${tags.map(()=>'?').join(',')}) ORDER BY node_id`).all(...tags).map(r=>r.node_id as string);}
 search(query:string){const tokens=tokenizeSearch(query);if(!tokens.length)return [];return this.db.prepare('SELECT id FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY bm25(nodes_fts),id').all(tokens.map(t=>'"'+t+'"').join(' OR ')).map(r=>r.id as string);}
 vectorSearch(vector:Float32Array){return this.db.prepare('SELECT id,embedding FROM nodes WHERE embedding IS NOT NULL').all().map(r=>{const blob=r.embedding as Uint8Array;const v=new Float32Array(Uint8Array.from(blob).buffer);return {id:r.id as string,score:v.length===vector.length?cosineSimilarity(vector,v):-1};}).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).map(r=>r.id);}
 async rebuildFromWorkspace(root:string){
  const lint=await lintKnowledgeBase(root,true);if(!lint.valid)throw new Error('Knowledge base validation failed: '+lint.errors.map(e=>e.message).join('; '));
  const nodes=await loadNodes(root),{layers}=await loadLayersConfig(root),client=new EmbeddingClient(await loadModelConfig(root));
  const vectors=await Promise.all(nodes.map(n=>n.status==='ACTIVE'?client.embed(n.title+'\n'+n.body):null));
  const manifest=nodes.filter(n=>n.status==='ACTIVE').map(n=>ManifestEntrySchema.parse(n));
  this.db.exec('BEGIN');
  try{this.db.exec('DELETE FROM nodes; DELETE FROM tag_mappings; DELETE FROM node_relations; DELETE FROM nodes_fts;');
   nodes.forEach((n,i)=>{const v=vectors[i];this.db.prepare('INSERT INTO nodes VALUES(?,?,?)').run(n.id,JSON.stringify(n),v?Buffer.from(v.buffer,v.byteOffset,v.byteLength):null);if(n.status!=='ACTIVE')return;this.db.prepare('INSERT INTO nodes_fts VALUES(?,?)').run(n.id,tokenizeSearch([n.title,n.body,...n.tags,...n.invariants].join(' ')).join(' '));for(const tag of new Set(n.tags))this.db.prepare('INSERT INTO tag_mappings VALUES(?,?)').run(tag,n.id);for(const type of ['depends_on','conflicts_with'] as const)for(const target of new Set(n.relations[type]))this.db.prepare('INSERT INTO node_relations VALUES(?,?,?)').run(n.id,target,type);});
   this.db.prepare("INSERT OR REPLACE INTO index_metadata VALUES('layers',?)").run(JSON.stringify(layers));
   this.db.exec('COMMIT');
  }catch(e){this.db.exec('ROLLBACK');throw e;}
  try{await writeData(join(root,'generated','manifest.json'),JSON.stringify(manifest,null,2)+'\n');}
  catch(error){console.warn('Published index is available, but manifest export failed:',error);}
  return manifest;
 }
 close(){this.db.close();}
}
