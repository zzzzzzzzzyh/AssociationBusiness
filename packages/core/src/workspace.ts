import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { loadLayersConfig, loadModelConfig, writeData } from './config.js';
import { loadNodes, normalizeRule, type RuleInput } from './loader.js';
import type { LogicIndexEngine } from './engine.js';
import { SqliteIndexStore, type IndexStore } from './store.js';
import { EmbeddingClient } from './embedding.js';
import { validateRules } from './linter.js';
import { LayersConfigFileSchema, ManifestEntrySchema, type LayersConfigFile, type LogicNode } from './types.js';

export function indexPath(root: string, path?: string) {
  return path === ':memory:' ? path : resolve(root, path ?? '.logic-index/index.sqlite');
}

export class RuleWorkspaceError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Serialize writes from the Web, CLI and MCP, including index builds. SQLite
 * releases the lease if the writer process exits. Readers use another database. */
export async function withWorkspaceWrite<T>(root: string, write: () => Promise<T>): Promise<T> {
  const dir = join(root, '.logic-index');
  await mkdir(dir, { recursive: true });
  const lease = new DatabaseSync(join(dir, 'workspace-lock.sqlite'));
  const deadline = Date.now() + 120_000;
  try {
    for (;;) {
      try {
        lease.exec('BEGIN IMMEDIATE');
        break;
      } catch (error) {
        if ((error as { errcode?: number }).errcode !== 5 || Date.now() >= deadline) throw error;
        await setTimeout(50);
      }
    }
    return await write();
  } finally {
    lease.close();
  }
}

const byId = (nodes: LogicNode[]) => new Map(nodes.map(node => [node.id, node]));
type RuleState = ReturnType<typeof readState>;

function readState(store: IndexStore, config: LayersConfigFile) {
  return { config, nodes: byId(store.getNodes()), drafts: byId(store.getDrafts()) };
}

function candidates(state: RuleState) {
  return new Map([...state.nodes, ...state.drafts]);
}

function setRule(state: RuleState, rule: LogicNode) {
  if (rule.status === 'DRAFT') state.drafts.set(rule.id, rule);
  else {
    state.nodes.set(rule.id, rule);
    state.drafts.delete(rule.id);
  }
}

function requireValid(result: ReturnType<typeof validateRules>) {
  if (!result.valid) throw new RuleWorkspaceError(400, result.errors.map(issue => issue.message).join('; '));
}

function layerFor(config: LayersConfigFile, id: string) {
  const layer = config.layers.find(item => item.id === id);
  if (!layer) throw new RuleWorkspaceError(400, `Unknown layer: ${id}`);
  return layer;
}

function publishedValidation(state: RuleState) {
  const rules = new Map([...state.drafts, ...state.nodes]);
  return validateRules(rules.values(), state.config, node => node.status === 'ACTIVE');
}

function changes(before: Map<string, LogicNode>, after: Map<string, LogicNode>, rebuild = false) {
  return [...new Set([...before.keys(), ...after.keys()])]
    .map(id => ({ id, node: after.get(id) }))
    .filter(({ id, node }) => rebuild || before.get(id) !== node);
}

function sameContent(a: LogicNode, b: LogicNode) {
  // Object field order is immaterial. Array order and the exact source quote are preserved.
  const comparable = ({ status: _status, filePath: _filePath, ...rule }: LogicNode) => JSON.stringify(rule, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value);
  return comparable(a) === comparable(b);
}

export class RuleWorkspace {
  constructor(readonly engine: Pick<LogicIndexEngine, 'rootDir' | 'store'>) {}
  get root() { return this.engine.rootDir; }
  private get store() { return this.engine.store; }

  getConfig() {
    const config = this.store.getConfig();
    if (!config) throw new Error('Rule database has not been initialized');
    return config;
  }

  list() {
    return this.store.readSnapshot(() => [...candidates(readState(this.store, this.getConfig())).values()]);
  }

  lint() {
    return this.store.readSnapshot(() => {
      const state = readState(this.store, this.getConfig());
      const errors = [...publishedValidation(state).errors, ...validateRules(candidates(state).values(), state.config).errors];
      return { valid: !errors.length, errors: [...new Map(errors.map(issue => [issue.code + issue.message, issue])).values()] };
    });
  }

  private async exportManifest(nodes: Iterable<LogicNode>) {
    const manifest = [...nodes].filter(node => node.status === 'ACTIVE').map(node => ManifestEntrySchema.parse(node))
      .sort((a, b) => a.id.localeCompare(b.id));
    try {
      await writeData(join(this.root, 'generated', 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    } catch (error) {
      console.warn('Rules committed, but manifest export failed:', error);
    }
    return manifest;
  }

  private async commit(before: RuleState, after: RuleState, rebuild = false, embed = true) {
    requireValid(publishedValidation(after));
    // Check layers on pending revisions even when the primary rule has the same ID.
    for (const draft of after.drafts.values()) layerFor(after.config, draft.layer);
    const updated = changes(before.nodes, after.nodes, rebuild);
    const drafts = changes(before.drafts, after.drafts);
    const config = rebuild || before.config !== after.config ? after.config : undefined;
    if (updated.length || drafts.length || config) {
      const embeddings = embed && updated.some(entry => entry.node?.status === 'ACTIVE')
        ? new EmbeddingClient(await loadModelConfig(this.root)) : undefined;
      const nodes = [];
      for (const entry of updated) {
        const vector = entry.node?.status === 'ACTIVE' ? await embeddings?.embed(entry.node.title + '\n' + entry.node.body) : null;
        nodes.push({ ...entry, vector });
      }
      this.store.commit(nodes, drafts, config, rebuild);
    }
    if (updated.length || config) return this.exportManifest(after.nodes.values());
    return [...after.nodes.values()].filter(node => node.status === 'ACTIVE').map(node => ManifestEntrySchema.parse(node));
  }

  private async migrate(defaultLayers: string[], embed = true) {
    if (this.store.getConfig()) return;
    const oldNodes = this.store.getNodes();
    const files = await loadNodes(this.root);
    const revisions = await loadNodes(this.root, 'drafts');
    const source = files.length ? files : oldNodes;
    for (const records of [source, revisions]) {
      if (byId(records).size !== records.length) throw new RuleWorkspaceError(400, 'Duplicate rule IDs in legacy data');
    }
    const config = await loadLayersConfig(this.root).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      const ids = [...new Set([...source, ...revisions].map(node => node.layer).concat(defaultLayers))];
      return LayersConfigFileSchema.parse({
        version: '1.0', project: 'LogicIndexEngine',
        layers: this.store.getLegacyLayers() ?? (ids.length ? ids : ['business-baseline'])
          .map(id => ({ id, name: id, mode: 'BASELINE', priority: 100 })),
      });
    });
    const before = readState(this.store, config);
    const after: RuleState = { config, nodes: new Map(), drafts: new Map() };
    for (const record of source) setRule(after, normalizeRule(record));
    for (const record of revisions) setRule(after, normalizeRule({ ...record, status: 'DRAFT' }));
    await this.commit(before, after, true, embed);
  }

  async initialize() { await withWorkspaceWrite(this.root, () => this.migrate([])); }

  private async change<T>(operation: (state: RuleState) => T, defaultLayers: string[] = [], embed = true) {
    return withWorkspaceWrite(this.root, async () => {
      await this.migrate(defaultLayers, embed);
      const before = readState(this.store, this.getConfig());
      const after: RuleState = { config: before.config, nodes: new Map(before.nodes), drafts: new Map(before.drafts) };
      const result = operation(after);
      await this.commit(before, after, false, embed);
      return result;
    });
  }

  async rebuild() {
    return withWorkspaceWrite(this.root, async () => {
      if (!this.store.getConfig()) {
        await this.migrate([]);
        return this.store.getNodes().filter(node => node.status === 'ACTIVE').map(node => ManifestEntrySchema.parse(node));
      }
      const state = readState(this.store, this.getConfig());
      return this.commit(state, state, true);
    });
  }

  async configure(config: LayersConfigFile) {
    await this.change(state => { state.config = LayersConfigFileSchema.parse(config); });
  }

  async save(input: RuleInput, create: boolean) {
    return this.change(state => {
      const current = state.drafts.get(input.id) ?? state.nodes.get(input.id);
      if (create && current) throw new RuleWorkspaceError(409, 'Node ID already exists');
      if (!create && !current) throw new RuleWorkspaceError(404, 'Unknown node');
      const layer = layerFor(state.config, input.layer);
      const rule = normalizeRule({ ...input, status: !layer.require_review && input.status === 'ACTIVE' ? 'ACTIVE' : 'DRAFT' });
      setRule(state, rule);
      return rule;
    });
  }

  async setStatus(id: string, status: LogicNode['status']) {
    return this.change(state => {
      const existing = state.nodes.get(id);
      const candidate = state.drafts.get(id) ?? existing;
      if (!candidate) throw new RuleWorkspaceError(404, 'Unknown node');
      if (status === 'DEPRECATED' && existing && state.drafts.has(id)) {
        const rule = { ...existing, status };
        state.nodes.set(id, rule);
        return rule;
      }
      const rule = { ...candidate, status };
      setRule(state, rule);
      return rule;
    });
  }

  async remove(id: string) {
    await this.change(state => {
      const draft = state.drafts.delete(id);
      if (!state.nodes.delete(id) && !draft) throw new RuleWorkspaceError(404, 'Unknown node');
    });
  }

  async propose(input: Omit<RuleInput, 'id' | 'status'>, targetId?: string) {
    return this.change(state => {
      if (!state.config.allow_draft_write) throw new RuleWorkspaceError(403, 'Draft proposals are disabled');
      const layer = layerFor(state.config, input.layer);
      if (layer.require_citation && (!input.citation.source.trim() || !input.citation.clause.trim())) {
        throw new RuleWorkspaceError(400, 'Citation source and clause are required');
      }
      if (targetId) {
        if (state.nodes.get(targetId)?.status !== 'ACTIVE') throw new RuleWorkspaceError(404, 'Unknown active rule');
        if (state.drafts.has(targetId)) throw new RuleWorkspaceError(409, 'A revision is already awaiting review');
      }
      const rule = normalizeRule({ ...input, id: targetId ?? 'RULE-' + randomUUID(), status: 'DRAFT' });
      setRule(state, rule);
      return rule;
    });
  }

  async importMined(rules: RuleInput[]) {
    return this.change(state => rules.map(input => {
      const previous = state.drafts.get(input.id) ?? state.nodes.get(input.id);
      if (previous) return previous;
      const layer = layerFor(state.config, input.layer);
      const rule = normalizeRule({ ...input, status: layer.require_review ? 'DRAFT' : 'ACTIVE' });
      setRule(state, rule);
      return rule;
    }), rules.map(rule => rule.layer));
  }

  async importStructured(rules: RuleInput[], sourceConfig?: LayersConfigFile) {
    return this.change(state => {
      if (sourceConfig) {
        const missing = sourceConfig.layers.filter(layer => !state.config.layers.some(target => target.id === layer.id));
        if (missing.length) {
          state.config = { ...state.config, layers: [...state.config.layers, ...missing.map(layer => ({ ...layer, require_review: true }))] };
        }
      }
      const changed = new Set<string>();
      const seen = new Set<string>();
      const counts = { created: 0, revised: 0, skipped: 0, pending: 0, published: 0 };
      for (const input of rules) {
        if (seen.has(input.id)) throw new RuleWorkspaceError(400, `Duplicate rule ID: ${input.id}`);
        seen.add(input.id);
        const layer = layerFor(state.config, input.layer);
        const rule = normalizeRule({ ...input, status: layer.require_review || input.status === 'DEPRECATED' ? 'DRAFT' : 'ACTIVE' });
        const draft = state.drafts.get(rule.id);
        const current = state.nodes.get(rule.id);
        if ((draft && sameContent(rule, draft)) || (current && sameContent(rule, current))) {
          counts.skipped++;
          continue;
        }
        if (draft && current) throw new RuleWorkspaceError(409, `${rule.id}: a different revision is already awaiting review`);
        setRule(state, rule);
        changed.add(rule.id);
        counts[current || draft ? 'revised' : 'created']++;
        counts[rule.status === 'DRAFT' ? 'pending' : 'published']++;
      }
      requireValid(validateRules(candidates(state).values(), state.config, node => changed.has(node.id), true));
      return counts;
    }, [], false);
  }

  exportRule(id: string) {
    return this.store.readSnapshot(() => {
      const state = readState(this.store, this.getConfig());
      const rule = state.drafts.get(id) ?? state.nodes.get(id);
      if (!rule) throw new RuleWorkspaceError(404, 'Unknown rule');
      return rule;
    });
  }

  exportPack() {
    return this.store.readSnapshot(() => {
      const state = readState(this.store, this.getConfig());
      const rules = new Map([...state.drafts, ...state.nodes]);
      return { config: state.config, rules: [...rules.values()] };
    });
  }
}

export async function importMinedRules(root: string, rules: RuleInput[], dbPath?: string) {
  if (!rules.length) return [];
  const store = new SqliteIndexStore(indexPath(root, dbPath));
  try {
    return await new RuleWorkspace({ rootDir: root, store }).importMined(rules);
  } finally {
    store.close();
  }
}
