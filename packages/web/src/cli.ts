#!/usr/bin/env node
import {createWebAdminServer} from './server.js';
const args=process.argv.slice(2),values:Record<string,string>={};
try {
 for(let i=0;i<args.length;i++){const key=args[i];if(!['--root','--port','--host','--db'].includes(key)||!args[i+1]||args[i+1].startsWith('--'))throw new Error(`Invalid argument: ${key}`);values[key]=args[++i];}
 const port=Number(values['--port']??3721);if(!Number.isInteger(port)||port<0||port>65535)throw new Error('Invalid port');
 const server=await createWebAdminServer({rootDir:values['--root']??process.env.LOGIC_INDEX_ROOT??process.cwd(),port,host:values['--host']??'127.0.0.1',dbPath:values['--db'],mcpToken:process.env.LOGIC_INDEX_MCP_TOKEN});
 console.log('LogicIndexEngine Web:',server.address());
 for(const signal of ['SIGINT','SIGTERM'] as const)process.on(signal,()=>server.close());
}catch(e){console.error(e instanceof Error?e.message:e);process.exitCode=1;}
