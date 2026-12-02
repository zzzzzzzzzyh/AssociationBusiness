import { resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ContextSchema, LogicIndexEngine, LogicNodeFrontmatterSchema, RuleWorkspace, SafeIdSchema, SqliteIndexStore, indexPath, sanitizeBusinessText, type LogicNode, type QueryResult } from '@logic-index/core';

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
  const engine = options.engine ?? new LogicIndexEngine(rootDir, new SqliteIndexStore(indexPath(rootDir, options.dbPath)));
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
    const workspace = new RuleWorkspace(engine);
    await workspace.initialize();
    const layers = z.array(SafeIdSchema).optional();
    const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
    const publicRule = ({ filePath: _filePath, ...rule }: LogicNode) => rule;
    const publicResult = (query: QueryResult) => ({
      nodes: query.nodes.map(publicRule),
      conflicts: query.conflicts.map(conflict => ({ ...conflict, nodes: conflict.nodes.map(publicRule) })),
    });

    server.registerTool('list_layers', {
      description: 'List layer definitions, published tags and applicability fields from published rules.',
      inputSchema: { audience: z.enum(['business', 'dev']).optional() }, annotations: readOnly,
    }, async ({ audience }) => {
      const definitions = (await engine.listLayers()).filter(layer => !audience || layer.audience.includes(audience));
      const layerIds = new Set(definitions.map(layer => layer.id));
      const published = engine.store.getNodes().filter(node => node.status === 'ACTIVE' && layerIds.has(node.layer));
      const tags = [...new Set(published.flatMap(node => node.tags))].sort();
      const contextFields = [...new Set(published.flatMap(node => Object.keys(node.context_match)))].sort();
      return result({ layers: definitions, tags, context_fields: contextFields }, 'layers');
    });

    server.registerTool('get_manifest', {
      description: 'Return lightweight metadata for active rules, optionally limited to selected layers.',
      inputSchema: { layers, status: z.literal('ACTIVE').optional() }, annotations: readOnly,
    }, async args => result(engine.getPublishedManifest(args.layers), 'manifest'));

    server.registerTool('search_rules', {
      description: 'Search active rules by query, tags or code paths. Context is matched strictly. Limit applies to ranked seeds.',
      inputSchema: {
        layers, context: ContextSchema.optional(), query: z.string().optional(),
        tags: z.array(z.string()).optional(), code_paths: z.array(z.string()).optional(),
        limit: z.number().int().nonnegative().optional(),
      }, annotations: readOnly,
    }, async args => result(publicResult(await engine.searchRules(args)), 'result'));

    server.registerTool('get_rules', {
      description: 'Read active rule cards by ID, optionally including their active one-hop relations.',
      inputSchema: { ids: z.array(SafeIdSchema), include_neighbors: z.boolean().optional() }, annotations: readOnly,
    }, async args => result(publicResult(engine.getRules(args.ids, args.include_neighbors)), 'result'));

    const proposal = LogicNodeFrontmatterSchema.omit({ id: true, status: true, summary: true, level: true }).extend({
      level: LogicNodeFrontmatterSchema.shape.level.default('INVARIANT'),
      body: z.string().trim().min(1),
      target_rule_id: SafeIdSchema.optional(),
    });
    server.registerTool('propose_rule', {
      description: 'Submit a rule draft for human review when draft proposals are enabled.',
      inputSchema: proposal.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    }, async args => {
      const { target_rule_id, ...input } = proposal.parse(args);
      const businessText = [input.title, input.body, ...input.invariants, ...input.alternatives];
      if (businessText.some(value => sanitizeBusinessText(value) !== value.trim())) {
        throw new Error('Rule text contains technical identifiers or paths');
      }
      const draft = await workspace.propose(input, target_rule_id);
      return result({ id: draft.id, status: draft.status }, 'draft');
    });
    return server;
  } catch (error) {
    await server.close();
    throw error;
  }
}
