import {readFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {basename,extname} from 'node:path';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {loadModelConfig,importMinedRules,type RuleInput,type RuleWorkspace,LogicNodeFrontmatterSchema,type LogicNode,type ModelConfig} from '@logic-index/core';
import {extractJson} from './llm.js';
export interface DocumentClause{clause:string;text:string;start:number;end:number}
export interface MineDocumentOptions{filePath:string;layer:string;rootDir:string;tags?:string[];sourceName?:string;effectiveDate?:string;modelConfig?:ModelConfig;maxClauses?:number;dbPath?:string;workspace?:RuleWorkspace}
const run=promisify(execFile);
export async function extractDocumentClauses(filePath:string):Promise<DocumentClause[]>{
 let text:string;const ext=extname(filePath).toLowerCase();
 if(ext==='.md'||ext==='.txt')text=await readFile(filePath,'utf8');
 else if(ext==='.pdf'||ext==='.docx'){
 const helper=fileURLToPath(new URL('../scripts/extract_doc.py',import.meta.url));let result:string|undefined;
 for(const python of ['python','python3']){try{const output=await run(python,[helper,filePath],{encoding:'utf8',maxBuffer:32*1024*1024,timeout:120000,env:{...process.env,PYTHONIOENCODING:'utf-8'}});result=output.stdout;break;}catch(e){const err=e as NodeJS.ErrnoException & {stderr?:string};if(err.code!=='ENOENT')throw new Error(`Document extraction failed: ${err.stderr||err.message}. Install Python and run: python -m pip install PyMuPDF python-docx`);}}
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
const Selection=z.object({clauses:z.array(z.object({index:z.number().int().nonnegative(),tags:z.array(z.string().min(1)).optional(),alternatives:z.array(z.string().min(1)).default([])}))});
export async function mineDocument(o:MineDocumentOptions):Promise<LogicNode[]>{
 if(o.maxClauses!==undefined&&(!Number.isInteger(o.maxClauses)||o.maxClauses<0))throw new Error('maxClauses must be a non-negative integer');
 const clauses=(await extractDocumentClauses(o.filePath)).slice(0,o.maxClauses),config=o.modelConfig??await loadModelConfig(o.rootDir),rules:RuleInput[]=[];
 for(let offset=0;offset<clauses.length;offset+=12){const batch=clauses.slice(offset,offset+12);
 const selected:z.infer<typeof Selection>=await extractJson(config,'Select actionable business clauses. Return {"clauses":[{"index":0,"tags":[],"alternatives":[]}]}. Indices refer to input batch; do not quote or rewrite source.',batch.map((c,index)=>({index,clause:c.clause,text:c.text})),Selection)??{clauses:batch.map((_,index)=>({index,alternatives:[]}))};
 const seen=new Set<number>();for(const entry of selected.clauses){if(entry.index>=batch.length)throw new Error('Model returned an unknown clause index');if(seen.has(entry.index))continue;seen.add(entry.index);const clause=batch[entry.index];
 const source=o.sourceName??basename(o.filePath),id='DOC-'+createHash('sha256').update(JSON.stringify([source,o.layer,clause.clause,clause.text])).digest('hex').slice(0,20);
 const front=LogicNodeFrontmatterSchema.parse({id,layer:o.layer,title:clause.text.trim().split(/\r?\n/)[0].replace(/^#+\s*/, '').slice(0,120),level:'HIGH_ADVICE',status:'DRAFT',tags:entry.tags?.length?entry.tags:o.tags??[],alternatives:entry.alternatives,citation:{source,clause:clause.clause,quote:clause.text,effective_date:o.effectiveDate??''}});
 rules.push({...front,body:clause.text});}
 }return o.workspace?o.workspace.importMined(rules):importMinedRules(o.rootDir,rules,o.dbPath);
}

