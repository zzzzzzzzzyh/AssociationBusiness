import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { cosineSimilarity } from './embedding.js';
import { parseRuleData } from './loader.js';
import { LayersConfigFileSchema, type LayersConfigFile, type LogicNode } from './types.js';

export function tokenizeSearch(text: string): string[] {
  const tokens: string[] = [];
  for (const part of text.toLowerCase().match(/[\p{Script=Han}]+|[\p{L}\p{N}_]+/gu) ?? []) {
    if (/\p{Script=Han}/u.test(part)) {
      const chars = Array.from(part);
      tokens.push(...chars);
      for (let i = 0; i < chars.length - 1; i++) tokens.push(chars[i] + chars[i + 1]);
    } else tokens.push(part);
  }
  return [...new Set(tokens)];
}

export type RuleChange = { id: string; node?: LogicNode; vector?: Float32Array | null };
export type DraftChange = { id: string; node?: LogicNode };
export type PublishedScope = { layers?: string[] };

export interface IndexStore {
  getNodes(): LogicNode[];
  hasPublished(scope: PublishedScope): boolean;
  hasPublishedExact(scope: PublishedScope, title: string, body: string): boolean;
  publishedTags(scope: PublishedScope): string[];
  publishedIds(scope: PublishedScope, ids?: string[]): string[];
  publishedNodes(scope: PublishedScope, ids: string[]): LogicNode[];
  publishedPaths(scope: PublishedScope): { id: string; paths: string[] }[];
  incomingConflicts(scope: PublishedScope, ids: string[]): string[];
  getDrafts(): LogicNode[];
  getConfig(): LayersConfigFile | undefined;
  hasRules(): boolean;
  readSnapshot<T>(read: () => T): T;
  lookupTags(tags: string[], scope?: PublishedScope): string[];
  search(query: string, scope?: PublishedScope): string[];
  vectorSearch(vector: Float32Array, minimum?: number, scope?: PublishedScope): string[];
  commit(nodes: RuleChange[], drafts: DraftChange[], config?: LayersConfigFile, rebuild?: boolean): void;
  close(): void;
}

const idsIn = 'SELECT value FROM json_each(?)';
const status = "json_extract(n.data,'$.status')";
const layer = "json_extract(n.data,'$.layer')";
function publishedFilter(scope?: PublishedScope) {
  if (!scope) return { sql: '1', params: [] };
  return scope.layers
    ? { sql: `${status} = 'ACTIVE' AND ${layer} IN (${idsIn})`, params: [JSON.stringify(scope.layers)] }
    : { sql: `${status} = 'ACTIVE'`, params: [] };
}

export class SqliteIndexStore implements IndexStore {
  readonly db: DatabaseSync;
  constructor(path = ':memory:') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS index_metadata(key TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS nodes(id TEXT PRIMARY KEY,data TEXT NOT NULL,embedding BLOB);
      CREATE TABLE IF NOT EXISTS rule_drafts(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tag_mappings(tag TEXT NOT NULL,node_id TEXT NOT NULL,PRIMARY KEY(tag,node_id));
      CREATE TABLE IF NOT EXISTS node_relations(source TEXT NOT NULL,target TEXT NOT NULL,type TEXT NOT NULL,PRIMARY KEY(source,target,type));
      CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(id UNINDEXED,content);
      CREATE INDEX IF NOT EXISTS nodes_status_layer ON nodes(json_extract(data,'$.status'),json_extract(data,'$.layer'),id);
      CREATE INDEX IF NOT EXISTS nodes_published_title ON nodes(json_extract(data,'$.title'))
        WHERE json_extract(data,'$.status')='ACTIVE';
      CREATE INDEX IF NOT EXISTS relations_target_type ON node_relations(target,type,source);
    `);
    try {
      this.migrateRuleLevels();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private migrateRuleLevels() {
    const selectNodes = this.db.prepare("SELECT id,data FROM nodes WHERE json_type(data,'$.level') IS NOT NULL");
    const selectDrafts = this.db.prepare("SELECT id,data FROM rule_drafts WHERE json_type(data,'$.level') IS NOT NULL");
    if (!selectNodes.get() && !selectDrafts.get()) return;

    this.transaction('BEGIN IMMEDIATE', () => {
      const updateNode = this.db.prepare('UPDATE nodes SET data=? WHERE id=?');
      const updateDraft = this.db.prepare('UPDATE rule_drafts SET data=? WHERE id=?');
      const insertTag = this.db.prepare('INSERT OR IGNORE INTO tag_mappings VALUES(?,?)');
      const deleteFts = this.db.prepare('DELETE FROM nodes_fts WHERE id=?');
      const insertFts = this.db.prepare('INSERT INTO nodes_fts VALUES(?,?)');
      for (const row of selectNodes.all()) {
        const node = parseRuleData(JSON.parse(row.data as string));
        updateNode.run(JSON.stringify(node), row.id);
        if (node.status !== 'ACTIVE') continue;
        for (const tag of node.tags) insertTag.run(tag, row.id);
        deleteFts.run(row.id);
        insertFts.run(row.id, tokenizeSearch([node.title, node.body, ...node.tags].join(' ')).join(' '));
      }
      for (const row of selectDrafts.all()) {
        const draft = parseRuleData(JSON.parse(row.data as string));
        updateDraft.run(JSON.stringify(draft), row.id);
      }
    });
  }

  private metadata(key: string): unknown {
    const row = this.db.prepare('SELECT data FROM index_metadata WHERE key=?').get(key);
    return row && JSON.parse(row.data as string);
  }

  getConfig() {
    const config = this.metadata('rule_config');
    return config ? LayersConfigFileSchema.parse(config) : undefined;
  }

  hasRules() {
    return Boolean(this.db.prepare('SELECT 1 FROM nodes UNION ALL SELECT 1 FROM rule_drafts LIMIT 1').get());
  }

  private transaction<T>(begin: string, operation: () => T): T {
    this.db.exec(begin);
    try {
      const value = operation();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  readSnapshot<T>(read: () => T): T { return this.transaction('BEGIN', read); }

  getNodes() { return this.db.prepare('SELECT data FROM nodes ORDER BY id').all().map(row => parseRuleData(JSON.parse(row.data as string))); }
  getDrafts() { return this.db.prepare('SELECT data FROM rule_drafts ORDER BY id').all().map(row => parseRuleData(JSON.parse(row.data as string))); }

  hasPublished(scope: PublishedScope) {
    const { sql, params } = publishedFilter(scope);
    return Boolean(this.db.prepare(`SELECT 1 FROM nodes n WHERE ${sql} LIMIT 1`).get(...params));
  }

  hasPublishedExact(scope: PublishedScope, title: string, body: string) {
    const { sql, params } = publishedFilter(scope);
    return Boolean(this.db.prepare(`
      SELECT 1 FROM nodes n WHERE ${sql}
      AND json_extract(n.data,'$.title')=? AND json_extract(n.data,'$.body')=? LIMIT 1
    `).get(...params, title, body));
  }

  publishedTags(scope: PublishedScope) {
    const { sql, params } = publishedFilter(scope);
    return this.db.prepare(`
      SELECT DISTINCT t.tag FROM tag_mappings t JOIN nodes n ON n.id=t.node_id
      WHERE ${sql} ORDER BY t.tag
    `).all(...params).map(row => row.tag as string);
  }

  publishedIds(scope: PublishedScope, ids?: string[]) {
    if (ids?.length === 0) return [];
    const { sql, params } = publishedFilter(scope);
    return this.db.prepare(`SELECT n.id FROM nodes n WHERE ${sql}${ids ? ` AND n.id IN (${idsIn})` : ''} ORDER BY n.id`)
      .all(...params, ...(ids ? [JSON.stringify(ids)] : [])).map(row => row.id as string);
  }

  publishedNodes(scope: PublishedScope, ids: string[]) {
    if (!ids.length) return [];
    const { sql, params } = publishedFilter(scope);
    return this.db.prepare(`SELECT n.data FROM nodes n WHERE n.id IN (${idsIn}) AND ${sql} ORDER BY n.id`)
      .all(JSON.stringify(ids), ...params).map(row => parseRuleData(JSON.parse(row.data as string)));
  }

  publishedPaths(scope: PublishedScope) {
    const { sql, params } = publishedFilter(scope);
    return this.db.prepare(`
      SELECT n.id,json_extract(n.data,'$.code_paths') AS paths FROM nodes n
      WHERE ${sql} AND json_array_length(n.data,'$.code_paths') > 0 ORDER BY n.id
    `).all(...params).map(row => ({ id: row.id as string, paths: JSON.parse(row.paths as string) as string[] }));
  }

  incomingConflicts(scope: PublishedScope, ids: string[]) {
    if (!ids.length) return [];
    const { sql, params } = publishedFilter(scope);
    return this.db.prepare(`
      SELECT DISTINCT n.id FROM node_relations r JOIN nodes n ON n.id=r.source
      WHERE r.target IN (${idsIn}) AND r.type='conflicts_with' AND ${sql} ORDER BY n.id
    `).all(JSON.stringify(ids), ...params).map(row => row.id as string);
  }

  lookupTags(tags: string[], scope?: PublishedScope) {
    if (!tags.length) return [];
    const { sql, params } = publishedFilter(scope);
    const join = scope ? 'JOIN nodes n ON n.id=t.node_id' : '';
    return this.db.prepare(`
      SELECT DISTINCT t.node_id FROM tag_mappings t ${join}
      WHERE t.tag IN (${idsIn}) AND ${sql} ORDER BY t.node_id
    `).all(JSON.stringify(tags), ...params).map(row => row.node_id as string);
  }

  search(query: string, scope?: PublishedScope) {
    const tokens = tokenizeSearch(query);
    if (!tokens.length) return [];
    const { sql, params } = publishedFilter(scope);
    const join = scope ? 'JOIN nodes n ON n.id=nodes_fts.id' : '';
    return this.db.prepare(`
      SELECT nodes_fts.id FROM nodes_fts ${join}
      WHERE nodes_fts MATCH ? AND ${sql} ORDER BY bm25(nodes_fts),nodes_fts.id
    `).all(tokens.map(token => '"' + token + '"').join(' OR '), ...params).map(row => row.id as string);
  }

  vectorSearch(vector: Float32Array, minimum = -1, scope?: PublishedScope) {
    const { sql, params } = publishedFilter(scope);
    const matches: {id:string; score:number}[] = [];
    const rows = this.db.prepare(`SELECT n.id,n.embedding FROM nodes n WHERE length(n.embedding)=? AND ${sql}`);
    const records = typeof rows.iterate === 'function'
      ? rows.iterate(vector.byteLength, ...params)
      : rows.all(vector.byteLength, ...params); // Node 22.12 lacks statement iteration.
    for (const row of records) {
      const stored = new Float32Array(Uint8Array.from(row.embedding as Uint8Array).buffer);
      const score = cosineSimilarity(vector, stored);
      if (score >= minimum) matches.push({ id: row.id as string, score });
    }
    return matches.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).map(row => row.id);
  }

  commit(nodes: RuleChange[], drafts: DraftChange[], config?: LayersConfigFile, rebuild = false) {
    this.transaction('BEGIN IMMEDIATE', () => {
      if (rebuild) this.db.exec('DELETE FROM nodes_fts; DELETE FROM tag_mappings; DELETE FROM node_relations;');
      const deleteNode = this.db.prepare('DELETE FROM nodes WHERE id=?');
      const putNode = this.db.prepare('INSERT OR REPLACE INTO nodes VALUES(?,?,?)');
      const deleteFts = this.db.prepare('DELETE FROM nodes_fts WHERE id=?');
      const putFts = this.db.prepare('INSERT INTO nodes_fts VALUES(?,?)');
      const deleteTags = this.db.prepare('DELETE FROM tag_mappings WHERE node_id=?');
      const putTag = this.db.prepare('INSERT INTO tag_mappings VALUES(?,?)');
      const deleteRelations = this.db.prepare('DELETE FROM node_relations WHERE source=?');
      const putRelation = this.db.prepare('INSERT INTO node_relations VALUES(?,?,?)');
      for (const { id, node, vector } of nodes) {
        deleteFts.run(id);
        deleteTags.run(id);
        deleteRelations.run(id);
        if (!node) {
          deleteNode.run(id);
          continue;
        }
        putNode.run(id, JSON.stringify(node), vector ? Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength) : null);
        if (node.status !== 'ACTIVE') continue;
        putFts.run(id, tokenizeSearch([node.title, node.body, ...node.tags].join(' ')).join(' '));
        for (const tag of new Set(node.tags)) putTag.run(tag, id);
        for (const type of ['depends_on', 'conflicts_with'] as const) {
          for (const target of new Set(node.relations[type])) putRelation.run(id, target, type);
        }
      }
      const deleteDraft = this.db.prepare('DELETE FROM rule_drafts WHERE id=?');
      const putDraft = this.db.prepare('INSERT OR REPLACE INTO rule_drafts VALUES(?,?)');
      for (const { id, node } of drafts) {
        if (node) putDraft.run(id, JSON.stringify(node));
        else deleteDraft.run(id);
      }
      if (config) this.db.prepare("INSERT OR REPLACE INTO index_metadata VALUES('rule_config',?)").run(JSON.stringify(config));
    });
  }

  close() { this.db.close(); }
}
