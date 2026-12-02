#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createLogicIndexMcpServer } from './server.js';
import { createLogicIndexMcpHttpServer } from './http.js';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      root: { type: 'string' }, db: { type: 'string' }, http: { type: 'boolean' },
      host: { type: 'string' }, port: { type: 'string' },
    },
    strict: true,
  });
  const rootDir = resolve(values.root ?? process.env.LOGIC_INDEX_ROOT ?? process.cwd());
  if (values.http) {
    const port = Number(values.port ?? 3722);
    if (values.port === '' || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port');
    const http = await createLogicIndexMcpHttpServer({
      rootDir, dbPath: values.db, host: values.host, port, token: process.env.LOGIC_INDEX_MCP_TOKEN,
    });
    const address = http.address();
    if (address && typeof address !== 'string') {
      const host = address.address.includes(':') ? `[${address.address}]` : address.address;
      console.error(`logic-index MCP HTTP ready: http://${host}:${address.port}/mcp`);
    }
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => http.close());
    return;
  }
  if (values.host !== undefined || values.port !== undefined) throw new Error('--host and --port require --http');
  const server = await createLogicIndexMcpServer({ rootDir, dbPath: values.db });
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    void server.close().then(() => process.exit(0), error => {
      console.error('Failed to close logic-index MCP server:', error);
      process.exit(1);
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  process.stdin.once('end', shutdown);
  try {
    await server.connect(new StdioServerTransport());
    console.error(`logic-index MCP server ready: ${rootDir}`);
  } catch (error) {
    await server.close();
    throw error;
  }
}
void main().catch(error => {
  console.error('Unable to start logic-index MCP server:', error);
  process.exitCode = 1;
});
