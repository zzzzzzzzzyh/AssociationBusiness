import { z } from 'zod';
export const SafeIdSchema=z.string().regex(/^[\w-]+$/);
const text=z.string().trim().min(1), strings=z.array(text);
export const ContextSchema=z.record(z.string(),z.union([text,strings]));
export type Context=z.infer<typeof ContextSchema>;
export const LayerConfigSchema=z.object({id:SafeIdSchema,name:text,priority:z.number(),mode:z.enum(['ADVISORY','GUIDANCE','BASELINE']),audience:z.array(z.enum(['business','dev'])).min(1),require_citation:z.boolean().default(false),enable_tag_lookup:z.boolean().default(false),description:z.string().default('')});
export type LayerConfig=z.infer<typeof LayerConfigSchema>;
export const LayersConfigFileSchema=z.object({version:text,project:text,layers:z.array(LayerConfigSchema).min(1)}).refine(v=>new Set(v.layers.map(l=>l.id)).size===v.layers.length,'Duplicate layer IDs');
export type LayersConfigFile=z.infer<typeof LayersConfigFileSchema>;
export const LogicNodeFrontmatterSchema=z.object({id:SafeIdSchema,layer:SafeIdSchema,title:text,level:text,status:z.enum(['DRAFT','ACTIVE','DEPRECATED']),tags:strings.default([]),context_match:z.record(z.string(),strings).default({}),invariants:strings.default([]),alternatives:strings.default([]),citation:z.object({source:z.string().default(''),clause:z.string().default(''),effective_date:z.string().optional(),quote:z.string().optional()}).default({source:'',clause:''}),relations:z.object({depends_on:strings.default([]),conflicts_with:strings.default([])}).default({depends_on:[],conflicts_with:[]}),summary:z.string().optional()});
export type LogicNodeFrontmatter=z.infer<typeof LogicNodeFrontmatterSchema>;
export const LogicNodeSchema=LogicNodeFrontmatterSchema.extend({body:z.string(),filePath:z.string(),summary:z.string()});
export type LogicNode=z.infer<typeof LogicNodeSchema>;
export const ContextProfileSchema=z.object({name:text,description:z.string().default(''),profile:ContextSchema});
export type ContextProfile=z.infer<typeof ContextProfileSchema>;
const date=z.string().refine(v=>Number.isFinite(Date.parse(v)),'Invalid date');
export const OverrideRecordSchema=z.object({id:SafeIdSchema,target_context:ContextSchema,rule_id:text,ref_id:text.optional(),reason:text,approved_by:text,created_at:date,expires_at:date.optional()});
export type OverrideRecord=z.infer<typeof OverrideRecordSchema>;
export type OverrideInput=Omit<OverrideRecord,'id'|'created_at'> & Partial<Pick<OverrideRecord,'id'|'created_at'>>;
export const ManifestEntrySchema=LogicNodeSchema.pick({id:true,layer:true,title:true,tags:true,summary:true});
export type ManifestEntry=z.infer<typeof ManifestEntrySchema>;
export const ConflictReportSchema=z.object({nodes:z.tuple([LogicNodeSchema,LogicNodeSchema]),layers:z.tuple([LayerConfigSchema,LayerConfigSchema]),suggestion:text});
export type ConflictReport=z.infer<typeof ConflictReportSchema>;
export const ModelConfigSchema=z.object({baseUrl:z.string().default(''),apiKey:z.string().default(''),chatModel:z.string().default(''),embeddingModel:z.string().default(''),enabled:z.boolean().default(false)});
export type ModelConfig=z.infer<typeof ModelConfigSchema>;
export interface QueryOptions {query?:string;tags?:string[];context?:Context;layers?:string[];includeDrafts?:boolean;limit?:number;refId?:string}
export type NodeMatch=LogicNode & {overrides:OverrideRecord[];isOverridden:boolean};
export interface QueryResult {nodes:NodeMatch[];conflicts:ConflictReport[];overrides:OverrideRecord[]}
