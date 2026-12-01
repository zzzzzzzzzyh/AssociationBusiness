import { join, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ContextSchema, LogicIndexEngine, OverrideRecordSchema, SqliteIndexStore } from '@logic-index/core';

export interface LogicIndexMcpServerOptions {
  rootDir: string;
  /** Relative paths resolve against rootDir; :memory: uses an in-memory index. */
  dbPath?: string;
  /** Injected engines remain owned by the caller. */
  engine?: LogicIndexEngine;
}

function result(value: unknown, arrayKey: string): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    structuredContent: Array.isArray(value) ? { [arrayKey]: value } : value as Record<string, unknown>,
  };
}

/** Await startup indexing before connecting a transport. Closing the server or
 * transport releases an internally created engine, but never an injected one.
 * Array results use named structuredContent wrappers because MCP requires objects.
 */
export async function createLogicIndexMcpServer(options: LogicIndexMcpServerOptions): Promise<McpServer> {
  const rootDir = resolve(options.rootDir);
  const dbPath = options.dbPath === ':memory:' ? ':memory:'
    : options.dbPath ? resolve(rootDir, options.dbPath) : join(rootDir, '.logic-index', 'index.sqlite');
  const engine = options.engine ?? new LogicIndexEngine(rootDir, new SqliteIndexStore(dbPath));
  const server = new McpServer({ name: '@logic-index/mcp-server', version: '0.1.0' });
  let closed = false;
  const release = () => {
    if (!closed) {
      closed = true;
      if (!options.engine) engine.close();
    }
  };
  server.server.onclose = release;
  const close = server.close.bind(server);
  server.close = async () => { try { await close(); } finally { release(); } };
  try {
    await engine.rebuildFromWorkspace();
    const filters = {
      context: ContextSchema.optional(), layers: z.array(z.string()).optional(),
      includeDrafts: z.boolean().optional(),
    };
    const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
    server.registerTool('list_layers', {
      description: 'List logic layers by descending priority, optionally filtered by audience.',
      inputSchema: { audience: z.enum(['business', 'dev']).optional() }, annotations: readOnly,
    }, async ({ audience }) => result((await engine.listLayers()).filter(layer => !audience || layer.audience.includes(audience)), 'layers'));
    server.registerTool('get_index_manifest', {
      description: 'Return lightweight node metadata for routing. Context matches strictly; drafts are excluded by default.',
      inputSchema: filters, annotations: readOnly,
    }, async args => result(await engine.getIndexManifest(args), 'manifest'));
    server.registerTool('query_nodes_with_context', {
      description: 'Retrieve full rule cards, one-hop dependencies, conflicts and valid overrides with strict context filtering. Limit applies to ranked seeds; global and related nodes may increase the returned count.',
      inputSchema: { ...filters, query: z.string().optional(), tags: z.array(z.string()).optional(),
        limit: z.number().int().nonnegative().optional(), refId: z.string().optional() }, annotations: readOnly,
    }, async args => result(await engine.queryNodesWithContext(args), 'result'));
    server.registerTool('lookup_by_tags', {
      description: 'Find active rules in enable_tag_lookup layers by tags, with matching overrides. Includes global rules unless includeGlobal is false.',
      inputSchema: { tags: z.array(z.string()), context: ContextSchema.optional(),
        refId: z.string().optional(), includeGlobal: z.boolean().optional() }, annotations: readOnly,
    }, async args => result(await engine.lookupByTags(args), 'nodes'));
    server.registerTool('register_override', {
      description: 'Persist an approved exception to an existing rule scoped to target context, optionally a reference and expiry. Provide a reason and human approver. An existing ID replaces that override.',
      inputSchema: OverrideRecordSchema.omit({ created_at: true }).extend({ id: OverrideRecordSchema.shape.id.optional() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    }, async args => result(await engine.registerOverride(args), 'override'));
    server.registerTool('rebuild_index', {
      description: 'Validate and rebuild the index after workspace edits. Returns the refreshed manifest.',
      inputSchema: {}, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    }, async () => result(await engine.rebuildFromWorkspace(), 'manifest'));
    return server;
  } catch (error) {
    await server.close();
    throw error;
  }
}
