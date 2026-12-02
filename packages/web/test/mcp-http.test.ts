import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { LayerConfig, LayersConfigFile, LogicNode, ManifestEntry, QueryResult } from '@logic-index/core';
import { createWebAdminServer } from '../src/index.js';
import { documentJobRules, type JobStatus } from './document-jobs.js';

test('MCP on the Web port observes reviewed, revised, automatically published and deprecated rules', async t => {
  const rootDir = await mkdtemp(join(tmpdir(), 'logic-index-publication-'));
  const web = await createWebAdminServer({ rootDir, port: 0 });
  const address = web.address();
  assert.ok(address && typeof address !== 'string');
  const mcp = new Client({ name: 'publication-test', version: '1.0.0' });
  const base = `http://127.0.0.1:${address.port}`;
  const transport = new StreamableHTTPClientTransport(new URL(base + '/mcp'));
  t.after(async () => {
    await mcp.close();
    await new Promise<void>((resolve, reject) => web.close(error => error ? reject(error) : resolve()));
    await rm(rootDir, { recursive: true, force: true });
  });
  await mcp.connect(transport);

  const request = async <T>(path: string, method = 'GET', data?: unknown, status = 200) => {
    const response = await fetch(base + '/api' + path, {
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
  const upload = async (filename: string, content: string, layer = 'policy-advisory') => {
    const { job } = await request<{ job: JobStatus }>('/miner/upload', 'POST',
      { filename, contentBase64: Buffer.from(content).toString('base64'), layer }, 202);
    return { nodes: await documentJobRules(base, job.id) };
  };

  assert.equal((await fetch(base)).status, 200);
  const existing = await request<LayersConfigFile>('/config/layers');
  await request('/config/layers', 'PUT', {
    ...existing, layers: [...existing.layers, { id: 'policy-advisory', name: 'Policy', mode: 'ADVISORY' }],
  });

  const quote = '第一条 alphaquartz must be approved.\n';
  const { nodes: [draft] } = await upload('policy.md', quote);
  assert.equal(draft.status, 'DRAFT');
  assert.equal(draft.body, quote.trim());
  assert.equal(draft.provenance.source, 'policy.md');
  assert.equal(draft.provenance.method, 'document');
  assert.ok(draft.provenance.created_at);
  const reference = { id: 'REFERENCE', layer: 'business-baseline', title: 'Reference',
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
  assert.deepEqual((await read(draft.id)).nodes[0].provenance, draft.provenance);
  assert.equal((await read(reference.id)).conflicts.length, 1);
  assert.equal((await call('search_rules', { code_paths: ['src\\billing\\charge.ts'], limit: 1 })).nodes[0].id, reference.id);

  const submitted = await call('propose_rule', {
    layer: draft.layer, title: 'New rule', body: 'Keep approval records.', source: 'Approval workflow',
  });
  assert.equal(submitted.status, 'DRAFT');
  const mcpDraft = await request<LogicNode>(`/nodes/${submitted.id}`);
  assert.equal(mcpDraft.status, 'DRAFT');
  assert.equal(mcpDraft.provenance.method, 'mcp');
  assert.equal(mcpDraft.provenance.source, 'Approval workflow');
  assert.ok(mcpDraft.provenance.created_at);
  assert.deepEqual((await read(submitted.id)).nodes, []);

  const settings = await request<LayersConfigFile>('/config/layers');
  const proposal = { layer: draft.layer, title: 'betasapphire', body: 'betasapphire requires approval.',
    target_rule_id: draft.id };
  settings.layers.find((layer: LayerConfig) => layer.id === draft.layer)!.require_review = false;
  const saved = await request<LayersConfigFile>('/config/layers', 'PUT', { ...settings, allow_draft_write: false });
  assert.equal(Object.hasOwn(saved, 'allow_draft_write'), false);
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
  assert.deepEqual((await read(draft.id)).nodes[0].provenance, draft.provenance);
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
