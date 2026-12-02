import type { DatabaseSync } from 'node:sqlite';
import type { LogicNode } from '@logic-index/core';

export interface DocumentJobInput {
  filename: string;
  filePath: string;
  layer: string;
  sourceName?: string;
  tags?: string[];
}

interface JobRow {
  id: string;
  payload: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  rule_ids: string;
  error: string | null;
}

function publicJob(row: JobRow) {
  const { filename, layer } = JSON.parse(row.payload) as DocumentJobInput;
  return {
    id: row.id, filename, layer, status: row.status, created_at: row.created_at,
    started_at: row.started_at, finished_at: row.finished_at,
    rule_ids: JSON.parse(row.rule_ids) as string[], error: row.error,
  };
}

export class DocumentJobQueue {
  private scheduled?: NodeJS.Immediate;
  private running?: Promise<void>;
  private wakeRequested = false;
  private controller = new AbortController();

  constructor(
    private db: DatabaseSync,
    private process: (input: DocumentJobInput, signal: AbortSignal) => Promise<LogicNode[]>,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS document_jobs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        rule_ids TEXT NOT NULL DEFAULT '[]',
        error TEXT
      );
    `);
  }

  resume() {
    this.db.exec("UPDATE document_jobs SET status='pending', started_at=NULL WHERE status='processing'");
    this.start();
  }

  enqueue(id: string, input: DocumentJobInput) {
    this.db.prepare('INSERT INTO document_jobs (id,payload,created_at) VALUES (?,?,?)')
      .run(id, JSON.stringify(input), new Date().toISOString());
    this.start();
    return this.get(id)!;
  }

  get(id: string) {
    const row = this.db.prepare('SELECT * FROM document_jobs WHERE id=?').get(id);
    return row ? publicJob(row as unknown as JobRow) : undefined;
  }

  list() {
    return this.db.prepare('SELECT * FROM document_jobs ORDER BY seq DESC').all()
      .map(row => publicJob(row as unknown as JobRow));
  }

  start() {
    if (this.scheduled || this.controller.signal.aborted) return;
    if (this.running) {
      this.wakeRequested = true;
      return;
    }
    this.scheduled = setImmediate(() => {
      this.scheduled = undefined;
      this.running = this.drain().catch(error => console.error('Document queue worker failed:', error))
        .finally(() => {
          this.running = undefined;
          if (this.wakeRequested) {
            this.wakeRequested = false;
            this.start();
          }
        });
    });
  }

  async stop() {
    this.controller.abort();
    if (this.scheduled) clearImmediate(this.scheduled);
    await this.running;
  }

  private async drain() {
    const { signal } = this.controller;
    while (!signal.aborted) {
      const row = this.db.prepare(`
        UPDATE document_jobs SET status='processing', started_at=?
        WHERE seq=(SELECT seq FROM document_jobs WHERE status='pending' ORDER BY seq LIMIT 1)
        RETURNING *
      `).get(new Date().toISOString()) as unknown as JobRow | undefined;
      if (!row) return;
      let ruleIds: string[];
      try {
        const nodes = await this.process(JSON.parse(row.payload) as DocumentJobInput, signal);
        ruleIds = nodes.map(node => node.id);
      } catch (error) {
        if (signal.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        this.db.prepare("UPDATE document_jobs SET status='failed', finished_at=?, error=? WHERE id=?")
          .run(new Date().toISOString(), message.slice(0, 1000), row.id);
        continue;
      }
      this.db.prepare("UPDATE document_jobs SET status='completed', finished_at=?, rule_ids=? WHERE id=?")
        .run(new Date().toISOString(), JSON.stringify(ruleIds), row.id);
    }
  }
}
