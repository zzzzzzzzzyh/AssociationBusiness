import { matchesGlob } from 'node:path';
import { loadModelConfig } from './config.js';
import { EmbeddingClient } from './embedding.js';
import { SqliteIndexStore, type IndexStore, type PublishedScope } from './store.js';
import { RuleWorkspace } from './workspace.js';
import { ManifestEntrySchema, type QueryOptions, type QueryResult, type LogicNode, type ConflictReport } from './types.js';

const modeRank = { BASELINE: 2, GUIDANCE: 1, ADVISORY: 0 };

const global = (node: LogicNode) => node.status === 'ACTIVE' && node.tags.some(tag => tag === 'global' || tag === 'global_style');
const normalizePath = (path: string) => path.replaceAll('\\', '/').replace(/^\.\//, '');
function pathMatches(path: string, pattern: string) {
  pattern = normalizePath(pattern);
  return matchesGlob(path, pattern) || matchesGlob(path, pattern.replace(/\/$/, '') + '/**');
}

function rankedSeeds(ranked: string[][], limit = 30) {
  const scores = new Map<string, number>();
  for (const list of ranked) {
    list.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (61 + rank)));
  }
  return [...scores].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit).map(([id]) => id);
}

const relatedIds = (node: LogicNode) => [...node.relations.depends_on, ...node.relations.conflicts_with];

/** Rank candidate IDs within one read snapshot. Callers decide which cards and relations to load. */
export function rankPublishedCandidates(
  store: IndexStore, options: QueryOptions, vector?: Float32Array | null,
  { manifestFallback = false, minimumVectorScore = -1 } = {},
) {
  const scope = { layers: options.layers };
  const ranked: string[][] = [];
  if (options.tags?.length) ranked.push(store.lookupTags(options.tags, scope));
  if (options.code_paths?.length) {
    const paths = options.code_paths.map(normalizePath);
    ranked.push(store.publishedPaths(scope).filter(rule =>
      rule.paths.some(pattern => paths.some(path => pathMatches(path, pattern))),
    ).map(rule => rule.id));
  }
  if (options.query?.trim()) ranked.push(store.search(options.query, scope));
  const semantic = vector ? store.vectorSearch(vector, minimumVectorScore, scope) : [];
  if (vector) ranked.push(semantic);
  if (manifestFallback || !ranked.length) ranked.push(store.publishedIds(scope));
  const ids = rankedSeeds(ranked, options.limit);
  const selected = new Set(ids);
  return { ids, semantic: semantic.filter(id => selected.has(id)) };
}

export class LogicIndexEngine {
  constructor(readonly rootDir: string, readonly store: IndexStore = new SqliteIndexStore()) {}

  async rebuildFromWorkspace() { return new RuleWorkspace(this).rebuild(); }

  async listLayers() {
    const layers = this.store.getConfig()?.layers ?? [];
    return [...layers].sort((a, b) => modeRank[b.mode] - modeRank[a.mode]);
  }

  private eligible(node: LogicNode, options: QueryOptions) {
    return (node.status === 'ACTIVE' || (options.includeDrafts && node.status === 'DRAFT'))
      && (!options.layers || options.layers.includes(node.layer));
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
    return this.store.readSnapshot(() => this.expandPublished({}, ids, includeNeighbors));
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

    return this.formatResult([...selected].map(id => eligible.get(id)!), eligible);
  }

  private expandPublished(scope: PublishedScope, ids: string[], includeNeighbors = true): QueryResult {
    const seeds = this.store.publishedNodes(scope, ids);
    const nodesById = new Map(seeds.map(node => [node.id, node]));
    const ordered = [...new Set(ids)].filter(id => nodesById.has(id));
    if (includeNeighbors && ordered.length) {
      const neighbors = [...new Set([
        ...ordered.flatMap(id => relatedIds(nodesById.get(id)!)),
        ...this.store.incomingConflicts(scope, ordered),
      ])].filter(id => !nodesById.has(id));
      for (const node of this.store.publishedNodes(scope, neighbors)) nodesById.set(node.id, node);
      ordered.push(...neighbors.filter(id => nodesById.has(id)));
    }
    const nodes = ordered.map(id => nodesById.get(id)!);
    const unseenReferences = [...new Set(nodes.flatMap(relatedIds))].filter(id => !nodesById.has(id));
    const eligible = new Set([...ordered, ...this.store.publishedIds(scope, unseenReferences)]);
    return this.formatResult(nodes, eligible);
  }

  private formatResult(selected: LogicNode[], eligible: ReadonlySet<string> | ReadonlyMap<string, LogicNode>): QueryResult {
    const nodes = selected.map(node => ({
      ...node,
      relations: {
        depends_on: node.relations.depends_on.filter(target => eligible.has(target)),
        conflicts_with: node.relations.conflicts_with.filter(target => eligible.has(target)),
      },
    }));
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
        conflicts.push({ nodes: [a, b], layers: [la, lb] });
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
      if (!options.includeDrafts) return this.queryPublished(options, manifestFallback, query, vector);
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

      const seeds = rankedSeeds(ranked.map(list => list.filter(id => ids.has(id))), options.limit);
      seeds.push(...eligible.filter(global).map(node => node.id));
      return this.expand(eligible, seeds);
    });
  }

  private queryPublished(options: QueryOptions, manifestFallback: boolean, query?: string, vector?: Float32Array | null) {
    const scope = { layers: options.layers };
    const { ids: seeds } = rankPublishedCandidates(this.store, { ...options, query }, vector, { manifestFallback });
    seeds.push(...this.store.lookupTags(['global', 'global_style'], scope));
    return this.expandPublished(scope, seeds);
  }

  searchRules(options: Omit<QueryOptions, 'includeDrafts'> = {}) {
    return this.query({ ...options, includeDrafts: false }, false);
  }

  queryNodesWithContext(options: QueryOptions = {}) { return this.query(options, true); }

  async lookupByTags(options: { tags: string[]; includeGlobal?: boolean }) {
    return this.store.readSnapshot(() => {
      const tags = options.includeGlobal === false ? options.tags : [...options.tags, 'global', 'global_style'];
      return this.store.publishedNodes({}, this.store.lookupTags(tags, {}));
    });
  }

  close() { this.store.close(); }
}
