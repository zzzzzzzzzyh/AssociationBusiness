import assert from 'node:assert/strict';
import { cp, mkdtemp, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { LogicIndexEngine, RuleWorkspace, SqliteIndexStore, indexPath, loadLayersConfig, loadNodes,
  type LayerConfig, type LayersConfigFile, type LogicNode, type ManifestEntry, type QueryResult } from '@logic-index/core';
import { createWebAdminServer } from '@logic-index/web';
import { createLogicIndexMcpServer } from '../src/index.js';

const example = fileURLToPath(new URL('../../../../examples/LogicIndexEngine/', import.meta.url));
async function seedExample(rootDir: string, dbPath?: string) {
  const engine = new LogicIndexEngine(rootDir, new SqliteIndexStore(indexPath(rootDir, dbPath)));
  try {
    const workspace = new RuleWorkspace(engine);
    await workspace.configure(await loadLayersConfig(example));
    const rules = await loadNodes(example);
    await workspace.importStructured(rules.map(rule => rule.status === 'DRAFT'
      ? { ...rule, context_match: { ...rule.context_match, draft_only: ['example'] } }
      : rule));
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

test('manifest, layers, direct reads and strict search expose active rules', async t => {
  const { call, client } = await setup(t);
  const definitions = await call<{ layers: LayerConfig[]; tags: string[]; context_fields: string[] }>('list_layers');
  assert.deepEqual(definitions.layers.map(layer => layer.id), ['business-baseline', 'policy-advisory']);
  assert.ok(definitions.layers.every(layer => layer.require_review));
  assert.deepEqual(definitions.context_fields, ['scope']);
  assert.deepEqual((await call<{ layers: LayerConfig[] }>('list_layers', { audience: 'dev' })).layers.map(l => l.id), ['business-baseline']);

  const manifest = await call<ManifestEntry[]>('get_manifest', { status: 'ACTIVE' });
  assert.deepEqual(manifest.map(entry => entry.id), ['NODE-001']);
  assert.deepEqual(Object.keys(manifest[0]).sort(), ['code_paths', 'id', 'layer', 'summary', 'tags', 'title']);
  assert.equal((await client.callTool({ name: 'get_manifest', arguments: { status: 'DRAFT' } })).isError, true);
  assert.deepEqual(await call<QueryResult>('get_rules', { ids: ['POL-001'] }), { nodes: [], conflicts: [] });
  assert.deepEqual((await call<QueryResult>('get_rules', { ids: ['NODE-001'] })).nodes.map(node => node.id), ['NODE-001']);

  for (const context of [undefined, {}, { scope: 'other' }]) {
    assert.deepEqual(await call<QueryResult>('search_rules', { tags: ['billing'], context }), { nodes: [], conflicts: [] });
  }
  const result = await call<QueryResult>('search_rules', { tags: ['billing'], context: { scope: 'general' }, limit: 1 });
  assert.deepEqual(result.nodes.map(node => node.id), ['NODE-001']);
  assert.ok(result.nodes[0].body.length);
  assert.equal((await client.callTool({ name: 'search_rules', arguments: { limit: -1 } })).isError, true);
});

test('running MCP observes reviewed, revised, automatically published and deprecated rules', async t => {
  const rootDir = await mkdtemp(join(tmpdir(), 'logic-index-publication-'));
  await cp(example, rootDir, { recursive: true });
  (await seedExample(rootDir)).close();
  const web = await createWebAdminServer({ rootDir, port: 0 });
  const address = web.address();
  assert.ok(address && typeof address !== 'string');
  const mcp = new Client({ name: 'publication-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../cli.js', import.meta.url)), '--root', rootDir],
    stderr: 'pipe',
  });
  t.after(async () => {
    await mcp.close();
    await new Promise<void>((resolve, reject) => web.close(error => error ? reject(error) : resolve()));
    await rm(rootDir, { recursive: true, force: true });
  });
  await mcp.connect(transport);
  await access(join(rootDir, '.logic-index', 'index.sqlite'));

  const request = async <T>(path: string, method = 'GET', data?: unknown, status = 200) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
      method, ...(data === undefined ? {} : {
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      }),
    });
    const output = await response.json();
    assert.equal(response.status, status, JSON.stringify(output));
    return output as T;
  };
  const call = async (name: string, args: Record<string, unknown> = {}, expectError = false) => {
    const response = await mcp.callTool({ name, arguments: args }) as CallToolResult;
    assert.equal(Boolean(response.isError), expectError, JSON.stringify(response.content));
    return response.structuredContent as any;
  };
  const read = async (...ids: string[]): Promise<QueryResult> => call('get_rules', { ids });
  const idsInSearch = async (query: string) => (await call('search_rules', { query })).nodes.map((n: {id: string}) => n.id);
  const publish = (id: string, status = 'ACTIVE', expected = 200) =>
    request(`/nodes/${id}/status`, 'PATCH', { status }, expected);
  const upload = (filename: string, content: string, layer = 'policy-advisory') =>
    request<{nodes: LogicNode[]}>('/miner/upload', 'POST', { filename, contentBase64: Buffer.from(content).toString('base64'), layer }, 201);

  const quote = '第一条 alphaquartz must be approved.\n';
  const { nodes: [draft] } = await upload('policy.md', quote);
  assert.equal(draft.status, 'DRAFT');
  assert.equal(draft.citation.quote, quote);
  const reference = { id: 'REFERENCE', layer: 'business-baseline', title: 'Reference', level: 'INVARIANT',
    body: 'Depends on the approval rule.', status: 'ACTIVE', code_paths: ['src/billing/**'],
    relations: { depends_on: [], conflicts_with: [draft.id] } };
  assert.equal((await request<LogicNode>('/nodes', 'POST', reference, 201)).status, 'DRAFT');
  await publish(reference.id);
  assert.deepEqual((await read(reference.id)).nodes[0].relations.conflicts_with, []);
  assert.deepEqual((await read(draft.id)).nodes, []);
  assert.deepEqual(await idsInSearch('alphaquartz'), []);
  assert.ok(!(await call('get_manifest')).manifest.some((n: ManifestEntry) => n.id === draft.id));

  await publish(draft.id);
  assert.ok((await call('get_manifest')).manifest.some((n: ManifestEntry) => n.id === draft.id));
  assert.deepEqual(await idsInSearch('alphaquartz'), [draft.id, reference.id]);
  assert.equal((await read(draft.id)).nodes[0].citation.quote, quote);
  assert.equal((await read(reference.id)).conflicts.length, 1);
  assert.equal((await call('search_rules', { code_paths: ['src\\billing\\charge.ts'], limit: 1 })).nodes[0].id, reference.id);

  const settings = await request<LayersConfigFile>('/config/layers');
  const proposal = { layer: draft.layer, title: 'betasapphire', body: 'betasapphire requires approval.',
    target_rule_id: draft.id, citation: draft.citation };
  await call('propose_rule', proposal, true);
  settings.allow_draft_write = true;
  settings.layers.find((layer: LayerConfig) => layer.id === draft.layer)!.require_review = false;
  await request('/config/layers', 'PUT', settings);
  await call('propose_rule', { ...proposal, body: 'Inspect src/File.ts before approval.' }, true);
  assert.equal((await call('propose_rule', proposal)).status, 'DRAFT');
  assert.equal((await request<LogicNode>(`/nodes/${draft.id}`)).status, 'DRAFT');
  assert.equal((await read(draft.id)).nodes[0].body, quote.trim());
  assert.deepEqual(await idsInSearch('betasapphire'), []);

  await request(`/nodes/${draft.id}`, 'PUT', { relations: { depends_on: ['MISSING'] } });
  await publish(draft.id, 'ACTIVE', 400);
  assert.equal((await request<LogicNode>(`/nodes/${draft.id}`)).title, 'betasapphire');
  assert.equal((await read(draft.id)).nodes[0].body, quote.trim());
  await request(`/nodes/${draft.id}`, 'PUT', { relations: {} });
  const db = new DatabaseSync(join(rootDir, '.logic-index', 'index.sqlite'));
  try {
    db.exec(`CREATE TRIGGER reject_revision BEFORE INSERT ON nodes
      WHEN NEW.data LIKE '%betasapphire%' BEGIN SELECT RAISE(ABORT, 'test publication error'); END`);
    await publish(draft.id, 'ACTIVE', 500);
    assert.equal((await request<LogicNode>(`/nodes/${draft.id}`)).status, 'DRAFT');
    assert.equal((await read(draft.id)).nodes[0].body, quote.trim());
    assert.deepEqual(await idsInSearch('alphaquartz'), [draft.id, reference.id]);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS reject_revision');
    db.close();
  }
  await publish(draft.id);
  assert.equal((await read(draft.id)).nodes[0].body, proposal.body);
  assert.deepEqual(await idsInSearch('alphaquartz'), []);
  assert.ok((await idsInSearch('betasapphire')).includes(draft.id));

  const { nodes: [automatic] } = await upload('auto.md', '第一条 gammaemerald must be reviewed.');
  assert.equal(automatic.status, 'ACTIVE');
  assert.ok((await idsInSearch('gammaemerald')).includes(automatic.id));
  assert.equal((await upload('policy.md', quote)).nodes[0].body, proposal.body);
  await publish(draft.id, 'DEPRECATED');
  assert.ok(!(await call('get_manifest')).manifest.some((n: ManifestEntry) => n.id === draft.id));
  assert.deepEqual(await idsInSearch('betasapphire'), []);
  assert.deepEqual((await read(draft.id)).nodes, []);
  const after = await read(reference.id);
  assert.deepEqual(after.nodes.map(node => node.id), [reference.id]);
  assert.deepEqual(after.nodes[0].relations.conflicts_with, []);
  assert.deepEqual(after.conflicts, []);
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
