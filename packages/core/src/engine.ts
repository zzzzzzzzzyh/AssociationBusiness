import {randomUUID} from 'node:crypto';
import {loadLayersConfig,loadModelConfig} from './config.js';
import {EmbeddingClient} from './embedding.js';
import {SqliteIndexStore,type IndexStore} from './store.js';
import {matchesContext,matchingOverrides,saveOverride,deleteOverride} from './overrides.js';
import {ManifestEntrySchema,OverrideRecordSchema,type QueryOptions,type QueryResult,type LogicNode,type NodeMatch,type Context,type OverrideInput,type LayerConfig,type ConflictReport} from './types.js';
const global=(n:LogicNode)=>n.status==='ACTIVE'&&n.tags.some(t=>t==='global'||t==='global_style');
/** Limits apply to ranked seeds. Required global and one-hop nodes are returned in addition. */
export class LogicIndexEngine {
 private layers:LayerConfig[]=[];
 constructor(readonly rootDir:string,readonly store:IndexStore=new SqliteIndexStore()){}
 async rebuildFromWorkspace(){const manifest=await this.store.rebuildFromWorkspace(this.rootDir);this.layers=(await loadLayersConfig(this.rootDir)).layers;return manifest;}
 async listLayers(){this.layers=(await loadLayersConfig(this.rootDir)).layers;return [...this.layers].sort((a,b)=>b.priority-a.priority);}
 private eligible(n:LogicNode,o:QueryOptions){return (n.status==='ACTIVE'||(o.includeDrafts&&n.status==='DRAFT'))&&(!o.layers||o.layers.includes(n.layer))&&matchesContext(n.context_match,o.context);}
 async getIndexManifest(o:QueryOptions={}){return this.store.getNodes().filter(n=>this.eligible(n,o)).map(n=>ManifestEntrySchema.parse(n));}
 private attach(n:LogicNode,context?:Context,refId?:string):NodeMatch{const overrides=matchingOverrides(this.store.getOverrides(),{rule_id:n.id,target_context:context,ref_id:refId});return {...n,overrides,isOverridden:overrides.length>0};}
 async queryNodesWithContext(o:QueryOptions={}):Promise<QueryResult>{
  if(o.limit!==undefined&&(!Number.isInteger(o.limit)||o.limit<0))throw new Error('limit must be a non-negative integer');
  await this.listLayers();
  const all=this.store.getNodes().filter(n=>this.eligible(n,o)),ids=new Set(all.map(n=>n.id));
  const lists:string[][]=[];
  if(o.tags?.length)lists.push(this.store.lookupTags(o.tags));
  if(o.query?.trim()){lists.push(this.store.search(o.query));const v=await new EmbeddingClient(await loadModelConfig(this.rootDir)).embed(o.query);if(v)lists.push(this.store.vectorSearch(v));}
  // Manifest fallback preserves recall when tags are missing or only partially supplied.
  lists.push(all.map(n=>n.id));
  const scores=new Map<string,number>();for(const list of lists)list.filter(id=>ids.has(id)).forEach((id,i)=>scores.set(id,(scores.get(id)??0)+1/(60+i+1)));
  const selected=new Set([...scores].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,o.limit??30).map(([id])=>id));
  for(const n of all)if(global(n))selected.add(n.id);
  const seeds=new Set(selected);
  for(const n of all){if(seeds.has(n.id))for(const target of [...n.relations.depends_on,...n.relations.conflicts_with])if(ids.has(target))selected.add(target);if(n.relations.conflicts_with.some(id=>seeds.has(id)))selected.add(n.id);}
  const nodes=all.filter(n=>selected.has(n.id)).map(n=>this.attach(n,o.context,o.refId));
  const conflicts:ConflictReport[]=[],seen=new Set<string>();
  for(const a of nodes)for(const id of a.relations.conflicts_with){const b=nodes.find(n=>n.id===id);if(!b)continue;const key=[a.id,b.id].sort().join('|');if(seen.has(key))continue;seen.add(key);const la=this.layers.find(l=>l.id===a.layer)!,lb=this.layers.find(l=>l.id===b.layer)!;const preferred=la.priority>lb.priority?a:lb.priority>la.priority?b:null;conflicts.push({nodes:[a,b],layers:[la,lb],suggestion:`${preferred?`Prefer ${preferred.id} according to higher layer priority`:'Review equal-priority rules with an approver'}; respect ${la.mode}/${lb.mode} intervention modes. Consider alternatives: ${[...a.alternatives,...b.alternatives].join('; ')||'review both rules'}. Register an override with reason and approval for an intentional deviation.`});}
  return {nodes,conflicts,overrides:[...new Map(nodes.flatMap(n=>n.overrides).map(r=>[r.id,r])).values()]};
 }
 async lookupByTags(o:{tags:string[];context?:Context;refId?:string;includeGlobal?:boolean}){const layers=await this.listLayers(),ids=new Set(this.store.lookupTags(o.tags));return this.store.getNodes().filter(n=>layers.some(l=>l.id===n.layer&&l.enable_tag_lookup)&&this.eligible(n,{context:o.context})&&(ids.has(n.id)||(o.includeGlobal!==false&&global(n)))).map(n=>this.attach(n,o.context,o.refId));}
 async registerOverride(input:OverrideInput){if(!this.store.getNodes().some(n=>n.id===input.rule_id))throw new Error(`Unknown rule: ${input.rule_id}`);const record=OverrideRecordSchema.parse({...input,id:input.id??randomUUID(),created_at:input.created_at??new Date().toISOString()});await saveOverride(this.rootDir,record);this.store.putOverride(record);return record;}
 async revokeOverride(id:string){const removed=await deleteOverride(this.rootDir,id);this.store.removeOverride(id);return removed;}
 close(){this.store.close();}
}
