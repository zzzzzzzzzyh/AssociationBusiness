import type { Context } from './types.js';

export function matchesContext(required:Context,context:Context={}){return Object.entries(required).every(([key,value])=>{const actual=context[key];return actual!==undefined&&(Array.isArray(value)?value:[value]).some(v=>(Array.isArray(actual)?actual:[actual]).includes(v));});}
