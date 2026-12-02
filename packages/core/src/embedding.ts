import {modelConnection, type ModelConfig} from './types.js';
export function cosineSimilarity(a:Float32Array,b:Float32Array){if(a.length!==b.length)throw new Error('Embedding dimensions differ');let dot=0,aa=0,bb=0;for(let i=0;i<a.length;i++){dot+=a[i]*b[i];aa+=a[i]*a[i];bb+=b[i]*b[i];}return aa&&bb?dot/Math.sqrt(aa*bb):0;}
export class EmbeddingClient {
 constructor(readonly config:ModelConfig){}
 get enabled(){return this.config.enabled&&this.config.embeddingEnabled!==false&&!!modelConnection(this.config,'embedding').baseUrl&&!!this.config.embeddingModel;}
 async embed(input:string):Promise<Float32Array|null>{if(!this.enabled)return null;const {baseUrl,apiKey}=modelConnection(this.config,'embedding');const r=await fetch(baseUrl.replace(/\/$/,'')+'/embeddings',{method:'POST',headers:{'Content-Type':'application/json',...(apiKey?{Authorization:`Bearer ${apiKey}`}:{})},body:JSON.stringify({model:this.config.embeddingModel,input}),signal:AbortSignal.timeout(30000)});if(!r.ok)throw new Error(`Embedding request failed: ${r.status}`);const d=await r.json() as {data?:{embedding?:number[]}[]};const v=d.data?.[0]?.embedding;if(!v?.length||!v.every(n=>typeof n==='number'&&Number.isFinite(n)))throw new Error('Invalid embedding response');return new Float32Array(v);}
}
