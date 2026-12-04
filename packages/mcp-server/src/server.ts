import { resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { LogicIndexEngine, LogicNodeFrontmatterSchema, RuleTagsDescription, RuleWorkspace, SafeIdSchema, SqliteIndexStore, indexPath, sanitizeBusinessText, type LogicNode, type QueryResult } from '@logic-index/core';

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

const ruleWritingGuidance = [
  'Make a card only for a concrete business decision, requirement, prohibition or exception supported by the source. Skip background, historical milestones, reform goals, and proposed legislation that does not itself state an actionable business rule.',
  'Submit one draft per distinct business question. Keep branches and exceptions that answer the same question together.',
  'Use a short topic title, such as "活动报名资格", without embedding conditions, thresholds, or outcomes in the title.',
  'Write the rule in plain business language. Keep it as short as possible while preserving the scope, decision or constraint, and necessary exceptions.',
  'Describe what the business requires. Avoid code snippets, implementation steps, algorithms, and technical identifiers. Put source code paths in code_paths and give a short source name in source when known.',
  RuleTagsDescription,
].join(' ');

/** Await startup indexing before connecting a transport. Closing the server or
 * transport releases an internally created engine, but never an injected one.
 * Array results use named structuredContent wrappers because MCP requires objects.
 */
export async function createLogicIndexMcpServer(options: LogicIndexMcpServerOptions, initializedWorkspace?: RuleWorkspace): Promise<McpServer> {
  const rootDir = resolve(options.rootDir);
  const engine = options.engine ?? new LogicIndexEngine(rootDir, new SqliteIndexStore(indexPath(rootDir, options.dbPath)));
  const server = new McpServer(
    { name: '@logic-index/mcp-server', version: '0.1.0' },
    {
      instructions: [
        'Before extraction, call list_layers with the intended layer to obtain existing tags. Reuse them for equivalent business concepts. Suggest a new tag only when the existing vocabulary cannot express a useful business category. Tags may be empty.',
        'Before submitting, use search_rules restricted to the target layer. Skip duplicates, revise compatible additions with target_rule_id, and ask for human judgment if the business scope or requirements conflict.',
        ruleWritingGuidance,
      ].join(' '),
    },
  );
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
    const workspace = initializedWorkspace ?? new RuleWorkspace(engine);
    if (!initializedWorkspace) await workspace.initialize();
    const layers = z.array(SafeIdSchema).optional();
    const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
    const publicRule = ({ filePath: _filePath, ...rule }: LogicNode) => rule;
    const publicResult = (query: QueryResult) => ({
      nodes: query.nodes.map(publicRule),
      conflicts: query.conflicts.map(conflict => ({ ...conflict, nodes: conflict.nodes.map(publicRule) })),
    });

    server.registerTool('list_layers', {
      description: 'List layer definitions and tags used by published rules. Pass layer to load that layer’s tag vocabulary before extracting rules.',
      inputSchema: { layer: SafeIdSchema.optional() }, annotations: readOnly,
    }, async ({ layer }) => {
      const definitions = (await engine.listLayers()).filter(item => !layer || item.id === layer);
      const published = layer ? workspace.publishedInLayer(layer) : engine.store.getNodes().filter(node => node.status === 'ACTIVE');
      const tags = [...new Set(published.flatMap(node => node.tags))].sort();
      return result({ layers: definitions, tags }, 'layers');
    });

    server.registerTool('get_manifest', {
      description: 'Return lightweight metadata for active rules, optionally limited to selected layers.',
      inputSchema: { layers, status: z.literal('ACTIVE').optional() }, annotations: readOnly,
    }, async args => result(engine.getPublishedManifest(args.layers), 'manifest'));

    server.registerTool('search_rules', {
      description: 'Search active rules by query, tags or code paths. Limit applies to ranked seeds.',
      inputSchema: {
        layers, query: z.string().optional(),
        tags: z.array(z.string()).optional().describe('Match any of these exact, independent tag values. Tags have no hierarchy or prefix matching.'),
        code_paths: z.array(z.string()).optional(),
        limit: z.number().int().nonnegative().optional(),
      }, annotations: readOnly,
    }, async args => result(publicResult(await engine.searchRules(args)), 'result'));

    server.registerTool('get_rules', {
      description: 'Read active rule cards by ID, optionally including their active one-hop relations.',
      inputSchema: { ids: z.array(SafeIdSchema), include_neighbors: z.boolean().optional() }, annotations: readOnly,
    }, async args => result(publicResult(engine.getRules(args.ids, args.include_neighbors)), 'result'));

    const proposal = LogicNodeFrontmatterSchema.omit({ id: true, status: true, provenance: true, citation: true }).extend({
      title: LogicNodeFrontmatterSchema.shape.title.describe('Short business topic. Put conditions, thresholds and outcomes in body.'),
      body: z.string().trim().min(1).describe('Answer one business question concisely in plain language. Include only applicable conditions, the rule itself, and necessary exceptions. Avoid code and implementation details.'),
      code_paths: LogicNodeFrontmatterSchema.shape.code_paths.describe('Optional source code paths or globs. Keep paths and implementation identifiers out of the title and body.'),
      source: z.string().trim().min(1).optional().describe('Optional source name for a new rule, such as a document title or repository. Creation date and import method are recorded automatically.'),
      target_rule_id: SafeIdSchema.optional().describe('The active rule ID when proposing a revision of the same business rule. Omit for a new rule.'),
      confirm_distinct: z.boolean().optional().describe('Set only after reviewing a reported similar rule and confirming that it answers a different business question.'),
    });
    server.registerTool('propose_rule', {
      description: 'Submit a new or revised rule as a draft for human review. ' + ruleWritingGuidance,
      inputSchema: proposal.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    }, async args => {
      const { target_rule_id, confirm_distinct, ...input } = proposal.parse(args);
      const businessText = [input.title, input.body];
      if (businessText.some(value => sanitizeBusinessText(value) !== value.trim())) {
        throw new Error('Rule text contains technical identifiers or paths');
      }
      const draft = await workspace.propose(input, target_rule_id, confirm_distinct);
      return result({ id: draft.id, status: draft.status }, 'draft');
    });
    return server;
  } catch (error) {
    await server.close();
    throw error;
  }
}
