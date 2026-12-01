#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createLogicIndexMcpServer } from './server.js';

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { root: { type: 'string' }, db: { type: 'string' } }, strict: true });
  const rootDir = resolve(values.root ?? process.env.LOGIC_INDEX_ROOT ?? process.cwd());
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
