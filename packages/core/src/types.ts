import { z } from 'zod';
export const SafeIdSchema=z.string().regex(/^[\w-]+$/);
const text=z.string().trim().min(1), strings=z.array(text);
export const RuleTagsDescription = [
  'Tags are independent, flat attributes of a rule. There are no parent tags, child tags, or inherited matches.',
  'Use short, reusable business terms and reuse existing tags where appropriate.',
  'For an activity check-in configuration rule, use ["活动", "签到", "配置"]. Use "分类" for a classification rule.',
  'Avoid compound tags that encode ancestry, such as activity-checkin or activity-setting.',
].join(' ');
export const LayerConfigSchema=z.object({id:SafeIdSchema,name:text,mode:z.enum(['ADVISORY','GUIDANCE','BASELINE']),require_review:z.boolean().default(true),description:z.string().default('')});
export type LayerConfig=z.infer<typeof LayerConfigSchema>;
export const LayersConfigFileSchema=z.object({version:text,layers:z.array(LayerConfigSchema).min(1)}).refine(v=>new Set(v.layers.map(l=>l.id)).size===v.layers.length,'Duplicate layer IDs');
export type LayersConfigFile=z.infer<typeof LayersConfigFileSchema>;
export const RuleProvenanceSchema=z.object({
  source:z.string().trim().optional(),
  created_at:z.iso.datetime({offset:true}).optional(),
  method:z.enum(['manual','mcp','document','code','package']).optional(),
});
const LegacyCitationSchema=z.object({
  source:z.string().default(''),clause:z.string().default(''),
  effective_date:z.string().optional(),quote:z.string().optional(),
});
export const LogicNodeFrontmatterSchema=z.object({
  id:SafeIdSchema,layer:SafeIdSchema,title:text,status:z.enum(['DRAFT','ACTIVE','DEPRECATED']),
  tags:strings.default([]).describe(RuleTagsDescription),code_paths:strings.default([]),
  provenance:RuleProvenanceSchema.default({}),
  citation:LegacyCitationSchema.optional(),
  relations:z.object({depends_on:strings.default([]),conflicts_with:strings.default([])}).default({depends_on:[],conflicts_with:[]}),
});
export type LogicNodeFrontmatter=z.infer<typeof LogicNodeFrontmatterSchema>;
export const LogicNodeSchema=LogicNodeFrontmatterSchema.extend({body:z.string(),filePath:z.string().optional()});
export type LogicNode=z.infer<typeof LogicNodeSchema>;
export const ManifestEntrySchema=LogicNodeSchema.pick({id:true,layer:true,title:true,tags:true,code_paths:true});
export type ManifestEntry=z.infer<typeof ManifestEntrySchema>;
export const ConflictReportSchema=z.object({nodes:z.tuple([LogicNodeSchema,LogicNodeSchema]),layers:z.tuple([LayerConfigSchema,LayerConfigSchema])});
export type ConflictReport=z.infer<typeof ConflictReportSchema>;
export const ModelConfigSchema=z.object({
  baseUrl:z.string().default(''),
  apiKey:z.string().default(''),
  chatModel:z.string().default(''),
  embeddingModel:z.string().default(''),
  enabled:z.boolean().default(false),
  chatEnabled:z.boolean().optional(),
  embeddingEnabled:z.boolean().optional(),
  chatBaseUrl:z.string().trim().optional(),
  chatApiKey:z.string().trim().optional(),
  embeddingBaseUrl:z.string().trim().optional(),
  embeddingApiKey:z.string().trim().optional(),
});
export type ModelConfig=z.infer<typeof ModelConfigSchema>;

export type ModelKind = 'chat' | 'embedding';

export function modelConnection(config: ModelConfig, kind: ModelKind) {
  const baseUrl = config[`${kind}BaseUrl`];
  const apiKey = config[`${kind}ApiKey`];
  if (baseUrl === undefined) return { baseUrl: config.baseUrl, apiKey: apiKey ?? config.apiKey };
  const sameAddress = baseUrl.replace(/\/+$/, '') === config.baseUrl.trim().replace(/\/+$/, '');
  return { baseUrl, apiKey: apiKey ?? (sameAddress ? config.apiKey : '') };
}
export interface QueryOptions {query?:string;tags?:string[];code_paths?:string[];layers?:string[];includeDrafts?:boolean;limit?:number}
export interface QueryResult {nodes:LogicNode[];conflicts:ConflictReport[]}
