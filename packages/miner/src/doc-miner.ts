import {readFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {basename,extname} from 'node:path';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {loadModelConfig,SqliteIndexStore,indexPath,type RuleInput,RuleWorkspace,LogicNodeFrontmatterSchema,RuleTagsDescription,type LogicNode,type ModelConfig} from '@logic-index/core';
import {extractJson} from './llm.js';
import { reviewDocumentRules } from './document-review.js';
export interface DocumentClause{clause:string;text:string;start:number;end:number}
export interface MineDocumentOptions{filePath:string;layer:string;rootDir:string;tags?:string[];sourceName?:string;modelConfig?:ModelConfig;maxClauses?:number;dbPath?:string;workspace?:RuleWorkspace;signal?:AbortSignal}
const run=promisify(execFile);
export async function extractDocumentClauses(filePath:string,signal?:AbortSignal):Promise<DocumentClause[]>{
 let text:string;const ext=extname(filePath).toLowerCase();
 if(ext==='.md'||ext==='.txt')text=await readFile(filePath,{encoding:'utf8',signal});
 else if(ext==='.pdf'||ext==='.docx'){
 const helper=fileURLToPath(new URL('../scripts/extract_doc.py',import.meta.url));let result:string|undefined;
 for(const python of ['python','python3']){try{const output=await run(python,[helper,filePath],{encoding:'utf8',signal,maxBuffer:32*1024*1024,timeout:120000,env:{...process.env,PYTHONIOENCODING:'utf-8'}});result=output.stdout;break;}catch(e){signal?.throwIfAborted();const err=e as NodeJS.ErrnoException & {stderr?:string};if(err.code!=='ENOENT')throw new Error(`Document extraction failed: ${err.stderr||err.message}. Install Python and run: python -m pip install PyMuPDF python-docx`);}}
 if(result===undefined)throw new Error('Python not found. Install Python, add it to PATH, then run: python -m pip install PyMuPDF python-docx');
 text=z.object({title:z.string(),text:z.string()}).parse(JSON.parse(result)).text;
 }else throw new Error(`Unsupported document type ${ext}; use .md, .txt, .pdf or .docx`);
 const heading=/^(?:[ \t]*#{1,6}[ \t]+[^\r\n]+|[ \t]*第[零〇一二三四五六七八九十百千万\d]+[章节条][^\r\n]*|[ \t]*(?:Chapter|Section|Article|Clause)\s+[\dIVXLC]+\b[^\r\n]*|[ \t]*[（(][一二三四五六七八九十百\d]+[）)][^\r\n]*|[ \t]*[一二三四五六七八九十]+、[^\r\n]*|[ \t]*(?:附录|附件|附则|Appendix|Annex)[^\r\n]*)/gim;
 const matches=[...text.matchAll(heading)],clauses:DocumentClause[]=[];
 if(!matches.length){const start=text.search(/\S/);if(start>=0)clauses.push({clause:'全文',text:text.slice(start),start,end:text.length});return clauses;}
 let boilerplate=false;
 for(let i=0;i<matches.length;i++){
 const m=matches[i],start=m.index!,end=matches[i+1]?.index??text.length,label=m[0].trim();
 if(/总则|前言|序言|附则|附录|附件|preamble|appendix|annex|general provisions/i.test(label)){boilerplate=true;continue;}
 if(/章|节|^#|^Chapter|^Section/i.test(label))boilerplate=false;
 if(boilerplate)continue;
 const slice=text.slice(start,end);const content=slice.slice(m[0].length).trim();
 // Chapter headings with no body are structural containers, not rules.
 if(!content&&!/第.+条|Article|Clause|[（(]/i.test(label))continue;
 const number=label.match(/第[零〇一二三四五六七八九十百千万\d]+条|(?:Article|Clause|Section)\s+[\dIVXLC]+|[（(][一二三四五六七八九十百\d]+[）)]/i)?.[0]??label.replace(/^#+\s*/, '');
 clauses.push({clause:number,text:slice,start,end});
 }return clauses;
}
const cardsSchema = z.object({ cards: z.array(z.object({
  title: z.string().trim().min(1).max(48).regex(/^[^\r\n]+$/),
  body: z.string().trim().min(1),
  tags: z.array(z.string().trim().min(1)).default([]),
  reuse_tags: z.array(z.string().trim().min(1)).default([]),
  new_tags: z.array(z.string().trim().min(1)).default([]),
  source_indices: z.array(z.number().int().nonnegative()).min(1),
})) });
type Card = z.infer<typeof cardsSchema>['cards'][number];
const extractionPrompt = [
  'Extract actionable business rules. Return JSON {"cards":[{"title":"会费收取范围","body":"简明的业务要求","reuse_tags":["会费"],"new_tags":[],"source_indices":[0]}]}.',
  'Write a card only when the source supports a concrete business decision, requirement, prohibition or exception. Skip background, historical milestones, proposed legislation, governance goals and descriptive wording that does not regulate the business itself.',
  'Use one short topic title per business question, preferably 4–16 Chinese characters for Chinese text. Leave article numbers, conditions, thresholds and outcomes out of the title.',
  'Merge fragments that answer the same business question, even across article boundaries. Split different business questions even if they are in one article.',
  'Write concise, maintainable rules in the source language. Keep conditions, limits, prohibitions, necessary exceptions and whether a provision is mandatory or advisory. Do not copy whole paragraphs, invent requirements, or include implementation details.',
  'Choose tags after writing each individual card, based on what that card governs. Put exact values from existing_tags in reuse_tags when they match the business concept. Use new_tags only for useful categories not already covered. Both lists may be empty.',
  'source_indices must be indices of supporting fragments in this batch. Multiple rules may cite the same fragment. Return an empty array if no actionable rule exists.',
  'Reuse a prior title only when the new evidence answers the same business question. Use distinct titles for different questions.',
  RuleTagsDescription,
].join(' ');

function* batches(clauses: DocumentClause[]) {
  const limit = 14_000;
  let chunks: { index: number; clause: string; text: string }[] = [];
  let size = 0;
  let index = 0;
  for (const clause of clauses) {
    for (let offset = 0; offset < clause.text.length; offset += limit) {
      const text = clause.text.slice(offset, offset + limit);
      if (chunks.length && size + text.length > limit) {
        yield chunks;
        chunks = [];
        size = 0;
      }
      chunks.push({ index: index++, clause: clause.clause, text });
      size += text.length;
    }
  }
  if (chunks.length) yield chunks;
}

const topicKey = (title: string) => title.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

export async function mineDocument(o: MineDocumentOptions): Promise<LogicNode[]> {
  if (o.maxClauses !== undefined && (!Number.isInteger(o.maxClauses) || o.maxClauses < 0)) {
    throw new Error('maxClauses must be a non-negative integer');
  }
  o.signal?.throwIfAborted();
  const clauses = (await extractDocumentClauses(o.filePath, o.signal)).slice(0, o.maxClauses);
  if (!clauses.length) return [];
  if (o.workspace) return mineClauses(o, clauses, o.workspace);
  const store = new SqliteIndexStore(indexPath(o.rootDir, o.dbPath));
  try {
    return await mineClauses(o, clauses, new RuleWorkspace({ rootDir: o.rootDir, store }));
  } finally {
    store.close();
  }
}

async function mineClauses(o: MineDocumentOptions, clauses: DocumentClause[], workspace: RuleWorkspace) {
  const config = o.modelConfig ?? await loadModelConfig(o.rootDir);
  const source = o.sourceName?.trim() || basename(o.filePath);
  const scope = { layers: [o.layer] };
  const store = workspace.engine.store;
  const vocabulary = new Map<string, string>();
  for (const tag of store.publishedTags(scope)) {
    const key = tag.normalize('NFKC').toLowerCase();
    if (!vocabulary.has(key)) vocabulary.set(key, tag);
  }
  const grouped = new Map<string, Card & { paragraphs: Set<string> }>();
  let usedModel = false;
  for (const fragments of batches(clauses)) {
    o.signal?.throwIfAborted();
    const result = await extractJson(config, extractionPrompt, {
      fragments, existing_tags: [...vocabulary.values()],
      prior_topics: [...grouped.values()].slice(-100).map(card => card.title),
    }, cardsSchema, { timeoutMs: 120_000, signal: o.signal });
    if (!result) break;
    usedModel = true;
    const available = new Set(fragments.map(fragment => fragment.index));
    for (const card of result.cards) {
      if (card.source_indices.some(index => !available.has(index))) throw new Error('模型返回了不属于当前批次的来源片段编号。');
      const resolved = (tag: string) => vocabulary.get(tag.normalize('NFKC').toLowerCase());
      card.tags = [...card.reuse_tags.flatMap(tag => resolved(tag) ?? []),
        ...[...card.new_tags, ...card.tags].map(tag => resolved(tag) ?? tag)];
      const key = topicKey(card.title);
      const existing = grouped.get(key);
      if (existing) {
        existing.paragraphs.add(card.body);
        existing.tags.push(...card.tags);
      } else grouped.set(key, { ...card, paragraphs: new Set([card.body]) });
    }
  }

  const makeRule = (key: unknown[], title: string, body: string, modelTags: string[] = []): RuleInput => {
    const id = 'DOC-' + createHash('sha256').update(JSON.stringify([source, o.layer, ...key])).digest('hex').slice(0, 20);
    const tags = [...new Set([...(o.tags ?? []), ...modelTags].map(tag => tag.trim()).filter(Boolean))];
    return { ...LogicNodeFrontmatterSchema.parse({
      id, layer: o.layer, title, status: 'DRAFT', tags, provenance: { source, method: 'document' },
    }), body };
  };
  const rules = usedModel
    ? [...grouped.entries()].map(([key, card]) => makeRule(['topic', key], card.title, [...card.paragraphs].join('\n\n'), card.tags))
    : clauses.map(clause => makeRule([clause.clause, clause.text],
      clause.text.trim().split(/\r?\n/)[0].replace(/^#+\s*/, '').slice(0, 120), clause.text));
  o.signal?.throwIfAborted();
  if (!rules.length) return [];
  if (!usedModel || !store.hasPublished(scope)) return workspace.importMined(rules);
  const reviewed = await reviewDocumentRules(rules, workspace, config, o.signal);
  o.signal?.throwIfAborted();
  return reviewed.rules.length ? workspace.importMined(reviewed.rules, reviewed) : [];
}

