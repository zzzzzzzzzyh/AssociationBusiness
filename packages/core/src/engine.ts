import { matchesGlob } from 'node:path';
import { loadModelConfig } from './config.js';
import { EmbeddingClient } from './embedding.js';
import { SqliteIndexStore, type IndexStore } from './store.js';
import { matchesContext } from './context.js';
import { RuleWorkspace } from './workspace.js';
import { ManifestEntrySchema, type QueryOptions, type QueryResult, type LogicNode, type ConflictReport } from './types.js';

const global = (node: LogicNode) => node.status === 'ACTIVE' && node.tags.some(tag => tag === 'global' || tag === 'global_style');
const normalizePath = (path: string) => path.replaceAll('\\', '/').replace(/^\.\//, '');
function pathMatches(path: string, pattern: string) {
  pattern = normalizePath(pattern);
  return matchesGlob(path, pattern) || matchesGlob(path, pattern.replace(/\/$/, '') + '/**');
}

export class LogicIndexEngine {
  constructor(readonly rootDir: string, readonly store: IndexStore = new SqliteIndexStore()) {}

  async rebuildFromWorkspace() { return new RuleWorkspace(this).rebuild(); }

  async listLayers() {
    const layers = this.store.getConfig()?.layers ?? [];
    return layers.sort((a, b) => b.priority - a.priority);
  }

  private eligible(node: LogicNode, options: QueryOptions) {
    return (node.status === 'ACTIVE' || (options.includeDrafts && node.status === 'DRAFT'))
      && (!options.layers || options.layers.includes(node.layer))
      && matchesContext(node.context_match, options.context);
  }

  async getIndexManifest(options: QueryOptions = {}) {
    return this.store.readSnapshot(() => this.queryNodes(options).filter(node => this.eligible(node, options))
      .map(node => ManifestEntrySchema.parse(node)));
  }

  getPublishedManifest(layers?: string[]) {
    return this.store.getNodes()
      .filter(node => node.status === 'ACTIVE' && (!layers || layers.includes(node.layer)))
      .map(node => ManifestEntrySchema.parse(node));
  }

  getRules(ids: string[], includeNeighbors = true) {
    return this.store.readSnapshot(() => this.expand(
      this.store.getNodes().filter(node => node.status === 'ACTIVE'), ids, includeNeighbors,
    ));
  }

  private expand(all: LogicNode[], seeds: string[], includeNeighbors = true): QueryResult {
    const eligible = new Map(all.map(node => [node.id, node]));
    const selected = new Set(seeds.filter(id => eligible.has(id)));
    if (includeNeighbors) {
      const seedSet = new Set(selected);
      for (const id of seedSet) {
        const { depends_on, conflicts_with } = eligible.get(id)!.relations;
        for (const target of [...depends_on, ...conflicts_with]) if (eligible.has(target)) selected.add(target);
      }
      for (const node of all) if (node.relations.conflicts_with.some(id => seedSet.has(id))) selected.add(node.id);
    }

    const nodes = [...selected].map(id => {
      const node = eligible.get(id)!;
      return {
        ...node,
        relations: {
          depends_on: node.relations.depends_on.filter(target => eligible.has(target)),
          conflicts_with: node.relations.conflicts_with.filter(target => eligible.has(target)),
        },
      };
    });
    const byId = new Map(nodes.map(node => [node.id, node]));
    const layers = new Map((this.store.getConfig()?.layers ?? []).map(layer => [layer.id, layer]));
    const conflicts: ConflictReport[] = [];
    const seen = new Set<string>();
    for (const a of nodes) {
      for (const id of a.relations.conflicts_with) {
        const b = byId.get(id);
        if (!b) continue;
        const key = [a.id, b.id].sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        const la = layers.get(a.layer)!;
        const lb = layers.get(b.layer)!;
        if (!la || !lb) continue;
        conflicts.push({
          nodes: [a, b], layers: [la, lb],
          suggestion: 'Review both rules, their layer priorities and any listed alternatives.',
        });
      }
    }
    return { nodes, conflicts };
  }

  private queryNodes(options: QueryOptions) {
    const nodes = this.store.getNodes();
    return options.includeDrafts
      ? [...new Map([...nodes, ...this.store.getDrafts()].map(node => [node.id, node])).values()]
      : nodes;
  }

  private async query(options: QueryOptions, manifestFallback: boolean): Promise<QueryResult> {
    if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 0)) {
      throw new Error('limit must be a non-negative integer');
    }
    const query = options.query?.trim();
    const vector = query ? await new EmbeddingClient(await loadModelConfig(this.rootDir)).embed(query) : undefined;
    return this.store.readSnapshot(() => {
      const eligible = this.queryNodes(options).filter(node => this.eligible(node, options));
      const ids = new Set(eligible.map(node => node.id));
      const ranked: string[][] = [];
      if (options.tags?.length) ranked.push(this.store.lookupTags(options.tags));
      if (options.code_paths?.length) {
        const paths = options.code_paths.map(normalizePath);
        ranked.push(eligible.filter(node => node.code_paths.some(pattern =>
          paths.some(path => pathMatches(path, pattern)),
        )).map(node => node.id));
      }
      if (query) ranked.push(this.store.search(query));
      if (vector) ranked.push(this.store.vectorSearch(vector));
      if (manifestFallback || !ranked.length) ranked.push(eligible.map(node => node.id));

      const scores = new Map<string, number>();
      for (const list of ranked) {
        list.filter(id => ids.has(id)).forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (61 + rank)));
      }
      const seeds = [...scores]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, options.limit ?? 30).map(([id]) => id);
      seeds.push(...eligible.filter(global).map(node => node.id));
      return this.expand(eligible, seeds);
    });
  }

  searchRules(options: Omit<QueryOptions, 'includeDrafts'> = {}) {
    return this.query({ ...options, includeDrafts: false }, false);
  }

  queryNodesWithContext(options: QueryOptions = {}) { return this.query(options, true); }

  async lookupByTags(options: Pick<QueryOptions, 'context'> & { tags: string[]; includeGlobal?: boolean }) {
    return this.store.readSnapshot(() => {
      const layers = new Set((this.store.getConfig()?.layers ?? []).filter(layer => layer.enable_tag_lookup).map(layer => layer.id));
      const ids = new Set(this.store.lookupTags(options.tags));
      return this.store.getNodes().filter(node => layers.has(node.layer) && this.eligible(node, options)
        && (ids.has(node.id) || (options.includeGlobal !== false && global(node))));
    });
  }

  close() { this.store.close(); }
}
