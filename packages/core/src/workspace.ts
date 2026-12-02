import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { loadLayersConfig, saveLayersConfig, writeData } from './config.js';
import { loadEditableRules, loadNodes, nodeDestination, writeNode, type RuleInput } from './loader.js';
import { LogicIndexEngine } from './engine.js';
import { SqliteIndexStore } from './store.js';
import { LogicNodeFrontmatterSchema, type LayersConfigFile, type LogicNode } from './types.js';

export function indexPath(root: string, path?: string) {
  return path === ':memory:' ? path : resolve(root, path ?? '.logic-index/index.sqlite');
}

export class RuleWorkspaceError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

class FileChanges {
  private originals = new Map<string, string | undefined>();

  async remember(path: string) {
    if (!this.originals.has(path)) {
      this.originals.set(path, await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      }));
    }
  }

  async write(path: string, input: RuleInput) {
    await this.remember(path);
    return writeNode(path, input);
  }

  async remove(path: string) {
    await this.remember(path);
    await rm(path, { force: true });
  }

  async rollback() {
    for (const [path, data] of [...this.originals].reverse()) {
      if (data === undefined) await rm(path, { force: true });
      else await writeData(path, data);
    }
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

export class RuleWorkspace {
  constructor(readonly engine: LogicIndexEngine) {}
  get root() { return this.engine.rootDir; }

  async initialize() {
    return withWorkspaceWrite(this.root, async () => {
      if (!this.engine.store.isReady()) await this.engine.rebuildFromWorkspace();
    });
  }

  async rebuild() {
    return withWorkspaceWrite(this.root, () => this.engine.rebuildFromWorkspace());
  }

  private async change<T>(operation: (files: FileChanges) => Promise<T>) {
    return withWorkspaceWrite(this.root, async () => {
      const files = new FileChanges();
      try {
        return await operation(files);
      } catch (error) {
        await files.rollback();
        throw error;
      }
    });
  }

  async configure(config: LayersConfigFile) {
    return this.change(async files => {
      await files.remember(join(this.root, 'layers.config.yaml'));
      await saveLayersConfig(this.root, config);
      await this.publish();
    });
  }

  private async layer(id: string) {
    const layer = (await loadLayersConfig(this.root)).layers.find(l => l.id === id);
    if (!layer) throw new RuleWorkspaceError(400, `Unknown layer: ${id}`);
    return layer;
  }

  private async writeRule(files: FileChanges, input: RuleInput) {
    const rule = { ...LogicNodeFrontmatterSchema.parse(input), body: input.body };
    const existing = (await loadNodes(this.root)).find(n => n.id === rule.id);
    const draft = (await loadNodes(this.root, 'drafts')).find(n => n.id === rule.id);
    const revision = rule.status === 'DRAFT' && existing && existing.status !== 'DRAFT';
    const previous = revision ? draft : existing;
    const path = nodeDestination(this.root, rule, previous, revision ? 'drafts' : 'nodes');
    const saved = await files.write(path, rule);
    if (previous && previous.filePath !== path) await files.remove(previous.filePath);
    if (!revision && draft) await files.remove(draft.filePath);
    return saved;
  }

  private async publish() {
    try {
      await this.engine.rebuildFromWorkspace();
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Knowledge base validation failed:')) {
        throw new RuleWorkspaceError(400, error.message);
      }
      throw error;
    }
  }

  async save(input: RuleInput, create: boolean) {
    return this.change(async files => {
      const current = (await loadEditableRules(this.root)).find(n => n.id === input.id);
      if (create && current) throw new RuleWorkspaceError(409, 'Node ID already exists');
      if (!create && !current) throw new RuleWorkspaceError(404, 'Unknown node');
      const layer = await this.layer(input.layer);
      const status = !layer.require_review && input.status === 'ACTIVE' ? 'ACTIVE' : 'DRAFT';
      const saved = await this.writeRule(files, { ...input, status });
      if (status === 'ACTIVE') await this.publish();
      return saved;
    });
  }

  async setStatus(id: string, status: LogicNode['status']) {
    return this.change(async files => {
      const existing = (await loadNodes(this.root)).find(n => n.id === id);
      const candidate = (await loadEditableRules(this.root)).find(n => n.id === id);
      if (!candidate) throw new RuleWorkspaceError(404, 'Unknown node');
      if (status === 'DEPRECATED' && existing && candidate.filePath !== existing.filePath) {
        const saved = await files.write(existing.filePath, { ...existing, status });
        await this.publish();
        return saved;
      }
      const saved = await this.writeRule(files, { ...candidate, status });
      // An ACTIVE card stays published while a revision is being drafted.
      if (status !== 'DRAFT') await this.publish();
      return saved;
    });
  }

  async remove(id: string) {
    return this.change(async files => {
      const existing = (await loadNodes(this.root)).find(n => n.id === id);
      const draft = (await loadNodes(this.root, 'drafts')).find(n => n.id === id);
      if (!existing && !draft) throw new RuleWorkspaceError(404, 'Unknown node');
      if (draft) await files.remove(draft.filePath);
      if (existing) await files.remove(existing.filePath);
      if (existing && existing.status !== 'DRAFT') await this.publish();
    });
  }

  async propose(input: Omit<RuleInput, 'id' | 'status'>, targetId?: string) {
    return this.change(async files => {
      const config = await loadLayersConfig(this.root);
      if (!config.allow_draft_write) throw new RuleWorkspaceError(403, 'Draft proposals are disabled');
      const layer = await this.layer(input.layer);
      if (layer.require_citation && (!input.citation.source.trim() || !input.citation.clause.trim())) {
        throw new RuleWorkspaceError(400, 'Citation source and clause are required');
      }
      if (targetId) {
        const target = (await loadNodes(this.root)).find(n => n.id === targetId && n.status === 'ACTIVE');
        if (!target) throw new RuleWorkspaceError(404, 'Unknown active rule');
        if ((await loadNodes(this.root, 'drafts')).some(n => n.id === targetId)) {
          throw new RuleWorkspaceError(409, 'A revision is already awaiting review');
        }
      }
      return this.writeRule(files, { ...input, id: targetId ?? 'RULE-' + randomUUID(), status: 'DRAFT' });
    });
  }

  async import(rules: RuleInput[]) {
    if (!rules.length) return [];
    return this.change(async files => {
      const existing = new Map((await loadEditableRules(this.root)).map(node => [node.id, node]));
      const config = await loadLayersConfig(this.root).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined; // Standalone mining can generate drafts before a rule pack exists.
      });
      const imported: LogicNode[] = [];
      let needsPublish = false;
      for (const rule of rules) {
        const previous = existing.get(rule.id);
        if (previous) {
          imported.push(previous);
          continue;
        }
        const layer = config?.layers.find(l => l.id === rule.layer);
        if (config && !layer) throw new RuleWorkspaceError(400, `Unknown layer: ${rule.layer}`);
        const status = layer?.require_review === false ? 'ACTIVE' : 'DRAFT';
        const saved = await files.write(nodeDestination(this.root, rule), { ...rule, status });
        existing.set(saved.id, saved);
        imported.push(saved);
        if (status === 'ACTIVE') needsPublish = true;
      }
      if (needsPublish) await this.publish();
      return imported;
    });
  }
}

export async function importMinedRules(root: string, rules: RuleInput[], dbPath?: string) {
  if (!rules.length) return [];
  const engine = new LogicIndexEngine(root, new SqliteIndexStore(indexPath(root, dbPath)));
  try {
    return await new RuleWorkspace(engine).import(rules);
  } finally {
    engine.close();
  }
}
