import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { LogicIndexEngine, RuleWorkspace, SqliteIndexStore, indexPath, loadLayersConfig, loadNodes,
  type LayerConfig, type LayersConfigFile, type LogicNode, type ManifestEntry, type QueryResult } from '@logic-index/core';
import { createLogicIndexMcpHttpServer, createLogicIndexMcpServer } from '../src/index.js';

const example = fileURLToPath(new URL('../../../../examples/LogicIndexEngine/', import.meta.url));
async function seedExample(rootDir: string, dbPath?: string) {
  const engine = new LogicIndexEngine(rootDir, new SqliteIndexStore(indexPath(rootDir, dbPath)));
  try {
    const workspace = new RuleWorkspace(engine);
    await workspace.configure(await loadLayersConfig(example));
    const rules = await loadNodes(example);
    await workspace.importStructured(rules);
    for (const rule of rules) {
      if (rule.status === 'ACTIVE') await workspace.setStatus(rule.id, 'ACTIVE');
    }
    return engine;
  } catch (error) {
    engine.close();
    throw error;
  }
}

async function setup(t: TestContext, dbPath: string | undefined = ':memory:') {
  const rootDir = await mkdtemp(join(tmpdir(), 'logic-index-mcp-'));

  await cp(example, rootDir, { recursive: true });
  const engine = await seedExample(rootDir, dbPath);
  const server = await createLogicIndexMcpServer({ rootDir, engine });

  const client = new Client({ name: 'integration-test', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    await server.close();
    engine.close();
    await rm(rootDir, { recursive: true, force: true });
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const response = await client.callTool({ name, arguments: args }) as CallToolResult;
    assert.ok(!response.isError, JSON.stringify(response.content));
    const content = response.content[0];
    assert.equal(content?.type, 'text');
    if (content.type !== 'text') throw new Error('Expected text result');
    const value: T = JSON.parse(content.text);
    assert.ok(response.structuredContent);
    if (!Array.isArray(value)) assert.deepEqual(response.structuredContent, value);
    else assert.deepEqual(Object.values(response.structuredContent)[0], value);
    return value;
  }
  return { rootDir, server, client, call };
}

test('advertises five tools with input schemas', async t => {
  const { client } = await setup(t);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['get_manifest', 'get_rules', 'list_layers', 'propose_rule', 'search_rules']);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool.description);
  }
});

test('proposal duplicate responses describe published and pending recovery paths', async t => {
  const { client } = await setup(t);
  const published = await client.callTool({ name: 'get_rules', arguments: { ids: ['NODE-001'] } }) as CallToolResult;
  const [rule] = published.structuredContent?.nodes as { title: string; body: string; layer: string }[];
  const duplicate = await client.callTool({
    name: 'propose_rule', arguments: { title: rule.title, body: rule.body, layer: rule.layer },
  }) as CallToolResult;
  assert.equal(duplicate.isError, true);
  assert.equal(duplicate.structuredContent?.code, 'RULE_REVIEW_REQUIRED');
  assert.equal(duplicate.structuredContent?.submitted, false);
  const publishSteps = duplicate.structuredContent?.next_steps as Record<string, unknown>;
  assert.deepEqual(publishSteps.read_published, {
    tool: 'get_rules', arguments: { ids: ['NODE-001'], include_neighbors: false },
  });

  const proposal = { title: 'Approval records', body: 'Keep approval records for each request.', layer: rule.layer };
  const created = await client.callTool({ name: 'propose_rule', arguments: proposal }) as CallToolResult;
  assert.equal(created.structuredContent?.status, 'DRAFT');
  const pending = await client.callTool({ name: 'propose_rule', arguments: proposal }) as CallToolResult;
  const pendingSteps = pending.structuredContent?.next_steps as Record<string, unknown>;
  assert.equal(pending.isError, true);
  assert.equal(pendingSteps.read_published, undefined);
  assert.deepEqual(pendingSteps.review_in_web, {
    rule_ids: [created.structuredContent?.id], reason: 'Pending drafts require human review in the Web admin.',
  });
});

test('Streamable HTTP requires its token and submits drafts to the shared rule database', async t => {
  const rootDir = await mkdtemp(join(tmpdir(), 'logic-index-http-'));
  const token = 'integration-test-token';
  const http = await createLogicIndexMcpHttpServer({ rootDir, port: 0, token });
  const client = new Client({ name: 'http-test', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    await new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve()));
    await rm(rootDir, { recursive: true, force: true });
  });
  const address = http.address();
  assert.ok(address && typeof address !== 'string');
  const url = new URL(`http://127.0.0.1:${address.port}/mcp`);
  assert.equal((await fetch(url, { method: 'POST' })).status, 401);
  assert.equal((await fetch(url, { headers: { Origin: 'https://other.example' } })).status, 403);

  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  assert.equal((await client.listTools()).tools.length, 5);
  const submitted = await client.callTool({
    name: 'propose_rule',
    arguments: { layer: 'business-baseline', title: 'Refund limit', body: 'A refund cannot exceed the payment.' },
  }) as CallToolResult;
  assert.equal(Boolean(submitted.isError), false);
  assert.equal(submitted.structuredContent?.status, 'DRAFT');
  const store = new SqliteIndexStore(indexPath(rootDir));
  try {
    assert.equal(store.getDrafts()[0].id, submitted.structuredContent?.id);
  } finally {
    store.close();
  }
});

test('manifest, layers, direct reads and search expose active rules', async t => {
  const { call, client } = await setup(t);
  const definitions = await call<{ layers: LayerConfig[]; tags: string[] }>('list_layers');
  assert.deepEqual(definitions.layers.map(layer => layer.id), ['business-baseline', 'policy-advisory']);
  assert.ok(definitions.layers.every(layer => layer.require_review));
  assert.equal(Object.hasOwn(definitions, 'context_fields'), false);

  const manifest = await call<ManifestEntry[]>('get_manifest', { status: 'ACTIVE' });
  assert.deepEqual(manifest.map(entry => entry.id), ['NODE-001']);
  assert.deepEqual(Object.keys(manifest[0]).sort(), ['code_paths', 'id', 'layer', 'tags', 'title']);
  assert.equal((await client.callTool({ name: 'get_manifest', arguments: { status: 'DRAFT' } })).isError, true);
  assert.deepEqual(await call<QueryResult>('get_rules', { ids: ['POL-001'] }), { nodes: [], conflicts: [] });
  assert.deepEqual((await call<QueryResult>('get_rules', { ids: ['NODE-001'] })).nodes.map(node => node.id), ['NODE-001']);

  const result = await call<QueryResult>('search_rules', { tags: ['billing'], limit: 1 });
  assert.deepEqual(result.nodes.map(node => node.id), ['NODE-001']);
  assert.ok(result.nodes[0].body.length);
  assert.equal((await client.callTool({ name: 'search_rules', arguments: { limit: -1 } })).isError, true);
});

test('CLI serves MCP over stdio and sends diagnostics to stderr', { timeout: 15000 }, async t => {
  const { rootDir } = await setup(t);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../cli.js', import.meta.url)), '--root', rootDir, '--db', ':memory:'],
    stderr: 'pipe',
  });
  let diagnostics = '';
  transport.stderr?.on('data', chunk => { diagnostics += String(chunk); });
  const client = new Client({ name: 'stdio-test', version: '1.0.0' });
  try {
    await client.connect(transport);
    assert.equal((await client.listTools()).tools.length, 5);
    assert.match(diagnostics, /logic-index MCP server ready:/);
  } finally {
    await client.close();
  }
});
