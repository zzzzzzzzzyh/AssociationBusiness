import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { LayerConfig, ManifestEntry, NodeMatch, OverrideRecord, QueryResult } from '@logic-index/core';
import { createLogicIndexMcpServer } from '../src/index.js';

const example = fileURLToPath(new URL('../../../../examples/association-business/', import.meta.url));
async function setup(t: TestContext, dbPath: string | undefined = ':memory:') {
  const rootDir = await mkdtemp(join(tmpdir(), 'logic-index-mcp-'));

  await cp(example, rootDir, { recursive: true });
  const server = await createLogicIndexMcpServer({ rootDir, dbPath });

  const client = new Client({ name: 'integration-test', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    await server.close();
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

test('advertises six tools with input schemas', async t => {
  const { client } = await setup(t);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['get_index_manifest', 'list_layers', 'lookup_by_tags', 'query_nodes_with_context', 'rebuild_index', 'register_override']);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool.description);
  }
});

test('lists layers by priority and filters audiences', async t => {
  const { call } = await setup(t);
  const layers = await call<LayerConfig[]>('list_layers');
  assert.deepEqual(layers.map(layer => layer.id), ['business-baseline', 'policy-advisory']);
  assert.ok(layers[0].priority > layers[1].priority);
  assert.deepEqual((await call<LayerConfig[]>('list_layers', { audience: 'dev' })).map(layer => layer.id), ['business-baseline']);
  assert.equal((await call<LayerConfig[]>('list_layers', { audience: 'business' })).length, 2);
});

test('manifest is lightweight and respects context, layer and draft filters', async t => {
  const { call } = await setup(t);
  assert.deepEqual(await call('get_index_manifest'), []);
  const entries = await call<ManifestEntry[]>('get_index_manifest', { context: { scope: 'general' } });
  assert.deepEqual(entries.map(entry => entry.id), ['NODE-001']);
  assert.deepEqual(Object.keys(entries[0]).sort(), ['id', 'layer', 'summary', 'tags', 'title']);
  assert.deepEqual((await call<ManifestEntry[]>('get_index_manifest', { includeDrafts: true })).map(entry => entry.id), ['POL-001']);
  assert.equal((await call<ManifestEntry[]>('get_index_manifest', { context: { scope: 'general' }, includeDrafts: true, layers: ['policy-advisory'] })).length, 1);
});

test('queries full cards with strict context filtering', async t => {
  const { call } = await setup(t);
  for (const context of [undefined, {}, { scope: 'other' }]) {
    const result = await call<QueryResult>('query_nodes_with_context', { tags: ['billing'], ...(context ? { context } : {}) });
    assert.deepEqual(result, { nodes: [], conflicts: [], overrides: [] });
  }
  const result = await call<QueryResult>('query_nodes_with_context', { query: 'invoice', tags: ['billing'], context: { scope: ['general'] }, limit: 1 });
  assert.deepEqual(result.nodes.map(node => node.id), ['NODE-001']);
  assert.ok(result.nodes[0].body.length);
  assert.equal(result.nodes[0].isOverridden, false);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.overrides, []);
  assert.equal((await call<QueryResult>('query_nodes_with_context', { context: { scope: 'general' }, limit: 0 })).nodes.length, 0);
});

test('tag lookup restricts layers and attaches only matching overrides, persisted across rebuilds', async t => {
  const { call, rootDir } = await setup(t);
  const args = { tags: ['billing'], context: { scope: 'general' }, refId: 'REQ-1' };
  assert.deepEqual(await call('lookup_by_tags', { tags: ['billing'] }), []);
  assert.deepEqual(await call('lookup_by_tags', { tags: ['governance'], context: args.context }), []);
  assert.deepEqual(await call('lookup_by_tags', { tags: ['unknown'], context: args.context, includeGlobal: false }), []);
  assert.equal((await call<NodeMatch[]>('lookup_by_tags', args))[0].isOverridden, false);
  const record = await call<OverrideRecord>('register_override', {
    target_context: args.context, rule_id: 'NODE-001', reason: 'Approved pilot exception', approved_by: 'reviewer', ref_id: 'REQ-1',
  });
  assert.ok(record.id);
  assert.ok(Number.isFinite(Date.parse(record.created_at)));
  assert.deepEqual(JSON.parse(await readFile(join(rootDir, 'overrides', `${record.id}.json`), 'utf8')), record);
  await call('rebuild_index');
  const nodes = await call<NodeMatch[]>('lookup_by_tags', args);
  assert.equal(nodes[0].isOverridden, true);
  assert.deepEqual(nodes[0].overrides, [record]);
  assert.equal((await call<NodeMatch[]>('lookup_by_tags', { ...args, refId: 'REQ-2' }))[0].isOverridden, false);
  assert.deepEqual((await call<QueryResult>('query_nodes_with_context', args)).overrides, [record]);
});

test('invalid arguments and unknown rules return tool errors without breaking the session', async t => {
  const { client, call } = await setup(t);
  for (const [name, args] of [
    ['lookup_by_tags', {}], ['query_nodes_with_context', { limit: -1 }],
    ['register_override', { target_context: {}, rule_id: 'missing', reason: 'test', approved_by: 'reviewer' }],
    ['register_override', { id: '../escape', target_context: {}, rule_id: 'NODE-001', reason: 'test', approved_by: 'reviewer' }],
    ['register_override', { target_context: {}, rule_id: 'NODE-001', reason: 'test', approved_by: 'reviewer', expires_at: 'invalid' }],
  ] as const) {
    assert.equal((await client.callTool({ name, arguments: args })).isError, true);
  }
  assert.equal((await call<LayerConfig[]>('list_layers')).length, 2);
});

test('rebuild sees edits and the default database is created under rootDir', async t => {
  const { call, rootDir } = await setup(t);
  // Exercise default persistent storage separately from the in-memory client.
  const persistent = await createLogicIndexMcpServer({ rootDir });
  await persistent.close();
  await access(join(rootDir, '.logic-index', 'index.sqlite'));
  const path = join(rootDir, 'nodes', 'business-baseline', 'NODE-001.md');
  const original = await readFile(path, 'utf8');
  await writeFile(path, original.replace('status: "ACTIVE"', 'status: "DRAFT"'));
  await call('rebuild_index');
  assert.deepEqual(await call('lookup_by_tags', { tags: ['billing'], context: { scope: 'general' } }), []);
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
    assert.equal((await client.listTools()).tools.length, 6);
    assert.match(diagnostics, /logic-index MCP server ready:/);
  } finally {
    await client.close();
  }
});
