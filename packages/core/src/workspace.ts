import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { loadModelConfig, writeData } from './config.js';
import { normalizeRule, type RuleInput } from './loader.js';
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

export type RuleMatch = { id: string; match: 'title' | 'body' | 'text' | 'vector' };
export type RuleConflictCandidate = { id: string; match: RuleMatch['match'] | 'pending_revision'; status: 'ACTIVE' | 'DRAFT'; title?: string };

export class RuleDuplicateError extends RuleWorkspaceError {
  constructor(readonly matches: RuleConflictCandidate[]) {
    super(409, `Similar rule: ${matches.map(match => match.id).join(', ')}. Check it before proposing a new rule.`);
  }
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

function setRuleStatus(state: RuleState, candidate: LogicNode, status: LogicNode['status']) {
  const existing = state.nodes.get(candidate.id);
  if (status === 'DEPRECATED' && existing && state.drafts.has(candidate.id)) {
    const rule = { ...existing, status };
    state.nodes.set(rule.id, rule);
    return rule;
  }
  const rule = { ...candidate, status };
  setRule(state, rule);
  return rule;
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
  // Import bookkeeping does not make an otherwise identical rule a revision.
  const comparable = ({ status: _status, filePath: _filePath, provenance, ...rule }: LogicNode) => JSON.stringify({
    ...rule, source: provenance.source || undefined,
  }, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value);
  return comparable(a) === comparable(b);
}

type OriginMethod = NonNullable<LogicNode['provenance']['method']>;

function newProvenance(source: string | undefined, method: OriginMethod, createdAt = new Date().toISOString()) {
  return { source, method, created_at: createdAt };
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

  publishedInLayer(layer: string) {
    return this.store.getNodes().filter(rule => rule.status === 'ACTIVE' && rule.layer === layer);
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

  private initializeDatabase(defaultLayers: string[]) {
    if (this.store.getConfig()) return;
    if (this.store.hasRules()) {
      throw new RuleWorkspaceError(409, 'This database has rules but no rule configuration. Use an empty database path.');
    }
    const config = LayersConfigFileSchema.parse({
      version: '1.0',
      layers: [...new Set(defaultLayers.length ? defaultLayers : ['business-baseline'])]
        .map(id => ({ id, name: id, mode: 'BASELINE' })),
    });
    this.store.commit([], [], config, true);
  }

  async initialize() {
    await withWorkspaceWrite(this.root, async () => this.initializeDatabase([]));
  }

  private async change<T>(operation: (state: RuleState) => T, defaultLayers: string[] = [], embed = true) {
    return withWorkspaceWrite(this.root, async () => {
      this.initializeDatabase(defaultLayers);
      const before = readState(this.store, this.getConfig());
      const after: RuleState = { config: before.config, nodes: new Map(before.nodes), drafts: new Map(before.drafts) };
      const result = operation(after);
      await this.commit(before, after, false, embed);
      return result;
    });
  }

  async rebuild() {
    return withWorkspaceWrite(this.root, async () => {
      this.initializeDatabase([]);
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
      const provenance = current
        ? { ...current.provenance, source: input.provenance.source ?? current.provenance.source }
        : newProvenance(input.provenance.source ?? input.citation?.source, 'manual');
      const rule = normalizeRule({ ...input, provenance, citation: current?.citation, status: !layer.require_review && input.status === 'ACTIVE' ? 'ACTIVE' : 'DRAFT' });
      setRule(state, rule);
      return rule;
    });
  }

  async setStatus(id: string, status: LogicNode['status']) {
    return this.change(state => {
      const candidate = state.drafts.get(id) ?? state.nodes.get(id);
      if (!candidate) throw new RuleWorkspaceError(404, 'Unknown node');
      return setRuleStatus(state, candidate, status);
    });
  }

  async remove(id: string) {
    await this.applyBatch([id], 'delete');
  }

  async applyBatch(ids: string[], action: 'publish' | 'deprecate' | 'delete') {
    return this.change(state => {
      const affected: string[] = [];
      for (const id of new Set(ids)) {
        const candidate = state.drafts.get(id) ?? state.nodes.get(id);
        if (!candidate) throw new RuleWorkspaceError(404, `Unknown rule: ${id}`);
        if (action === 'delete') {
          state.nodes.delete(id);
          state.drafts.delete(id);
        } else if (action === 'publish' && candidate.status !== 'ACTIVE') {
          setRuleStatus(state, candidate, 'ACTIVE');
        } else if (action === 'deprecate' && state.nodes.get(id)?.status === 'ACTIVE') {
          setRuleStatus(state, candidate, 'DEPRECATED');
        } else {
          continue;
        }
        affected.push(id);
      }
      return affected;
    });
  }

  async propose(
    input: Omit<RuleInput, 'id' | 'status' | 'provenance' | 'citation'> & { source?: string },
    targetId?: string, confirmDistinct = false, similar: RuleMatch[] = [],
  ) {
    return this.change(state => {
      layerFor(state.config, input.layer);
      if (targetId) {
        const target = state.nodes.get(targetId);
        if (target?.status !== 'ACTIVE') throw new RuleWorkspaceError(404, 'Unknown active rule');
        if (target.layer !== input.layer) throw new RuleWorkspaceError(400, 'Revision must use the original rule layer');
        if (state.drafts.has(targetId)) throw new RuleDuplicateError([{ id: targetId, match: 'pending_revision', status: 'DRAFT' }]);
      } else if (!confirmDistinct) {
        const key = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
        const title = key(input.title), body = key(input.body);
        const matches = new Map<string, RuleConflictCandidate>();
        for (const rule of [...state.drafts.values(), ...state.nodes.values()]) {
          if (rule.layer !== input.layer || rule.status === 'DEPRECATED' || matches.has(rule.id)) continue;
          const match = key(rule.body) === body ? 'body' : key(rule.title) === title ? 'title' : undefined;
          if (match) matches.set(rule.id, { id: rule.id, match, status: rule.status, ...(rule.status === 'ACTIVE' ? { title: rule.title } : {}) });
        }
        for (const candidate of similar) {
          const rule = state.nodes.get(candidate.id);
          if (rule?.status !== 'ACTIVE' || rule.layer !== input.layer || matches.has(rule.id)) continue;
          matches.set(rule.id, { ...candidate, status: 'ACTIVE', title: rule.title });
        }
        if (matches.size) throw new RuleDuplicateError([...matches.values()].slice(0, 5));
      }
      const { source, ...fields } = input;
      const previous = targetId ? state.nodes.get(targetId) : undefined;
      const provenance = previous?.provenance ?? newProvenance(source, 'mcp');
      const rule = normalizeRule({ ...fields, provenance, citation: previous?.citation, id: targetId ?? 'RULE-' + randomUUID(), status: 'DRAFT' });
      setRule(state, rule);
      return rule;
    });
  }

  async importMined(rules: RuleInput[], options: {
    revisions?: ReadonlyMap<string, { target: LogicNode; body: string }>;
    review?: ReadonlySet<string>;
  } = {}) {
    return this.change(state => rules.map(input => {
      const revision = options.revisions?.get(input.id);
      if (revision) {
        const current = state.nodes.get(revision.target.id);
        const pending = state.drafts.get(revision.target.id);
        if (pending?.body === revision.body) return pending;
        if (current?.status === 'ACTIVE' && current.layer === input.layer && !pending && sameContent(current, revision.target)) {
          const revised = normalizeRule({
            ...current, status: 'DRAFT', body: revision.body,
            tags: [...new Set([...current.tags, ...input.tags])],
          });
          setRule(state, revised);
          return revised;
        }
      }
      const previous = state.drafts.get(input.id) ?? state.nodes.get(input.id);
      if (previous) return previous;
      const layer = layerFor(state.config, input.layer);
      const provenance = newProvenance(input.provenance.source ?? input.citation?.source, input.provenance.method ?? 'package', input.provenance.created_at);
      const rule = normalizeRule({ ...input, provenance, status: layer.require_review || revision || options.review?.has(input.id) ? 'DRAFT' : 'ACTIVE' });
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
        const draft = state.drafts.get(input.id);
        const current = state.nodes.get(input.id);
        const previous = draft ?? current;
        const imported = input.provenance;
        const provenance = previous
          ? { ...previous.provenance, source: imported.source ?? previous.provenance.source }
          : newProvenance(imported.source, imported.method ?? 'package', imported.created_at);
        const rule = normalizeRule({ ...input, provenance, status: layer.require_review || input.status === 'DEPRECATED' ? 'DRAFT' : 'ACTIVE' });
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
