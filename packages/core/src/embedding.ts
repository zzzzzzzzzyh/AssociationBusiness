import {modelConnection, type ModelConfig} from './types.js';
export function cosineSimilarity(a:Float32Array,b:Float32Array){if(a.length!==b.length)throw new Error('Embedding dimensions differ');let dot=0,aa=0,bb=0;for(let i=0;i<a.length;i++){dot+=a[i]*b[i];aa+=a[i]*a[i];bb+=b[i]*b[i];}return aa&&bb?dot/Math.sqrt(aa*bb):0;}
export class EmbeddingClient {
 constructor(readonly config:ModelConfig){}
 get enabled(){return this.config.enabled&&this.config.embeddingEnabled!==false&&!!modelConnection(this.config,'embedding').baseUrl&&!!this.config.embeddingModel;}
 private async request(input: string | string[], signal?: AbortSignal) {
   const {baseUrl,apiKey}=modelConnection(this.config,'embedding');
   const timeout = AbortSignal.timeout(30_000);
   const response = await fetch(baseUrl.replace(/\/$/,'')+'/embeddings', {
     method:'POST', headers:{'Content-Type':'application/json',...(apiKey?{Authorization:`Bearer ${apiKey}`}:{})},
     body:JSON.stringify({model:this.config.embeddingModel,input}),
     signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
   });
   if (!response.ok) throw new Error(`Embedding request failed: ${response.status}`);
   return (await response.json() as {data?: {index?: number; embedding?: number[]}[]}).data;
 }
 private vector(values?: number[]) {
   if (!Array.isArray(values) || !values.length || !values.every(n => typeof n === 'number' && Number.isFinite(Math.fround(n)))) {
     throw new Error('Invalid embedding response');
   }
   return new Float32Array(values);
 }
 async embed(input: string, signal?: AbortSignal): Promise<Float32Array | null> {
   if (!this.enabled) return null;
   return this.vector((await this.request(input, signal))?.[0]?.embedding);
 }
 async embedMany(input: string[], signal?: AbortSignal): Promise<Float32Array[]> {
   if (!this.enabled || !input.length) return [];
   if (input.length === 1) return [(await this.embed(input[0], signal))!];
   const response = await this.request(input, signal);
   if (!Array.isArray(response) || response.length !== input.length) throw new Error('Invalid embedding batch');
   const ordered = new Map<number, Float32Array>();
   for (const [position, item] of response.entries()) {
     const index = item.index ?? position;
     if (!Number.isInteger(index) || index < 0 || index >= input.length || ordered.has(index)) throw new Error('Invalid embedding index');
     ordered.set(index, this.vector(item.embedding));
   }
   return input.map((_, index) => ordered.get(index)!);
 }
}
