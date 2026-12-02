import { setTimeout } from 'node:timers/promises';
import type { LogicNode } from '@logic-index/core';

export type JobStatus = { id: string; status: 'pending' | 'processing' | 'completed' | 'failed'; rule_ids: string[]; error?: string };

export async function documentJobRules(base: string, id: string): Promise<LogicNode[]> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const response = await fetch(base + '/api/miner/jobs/' + encodeURIComponent(id));
    if (!response.ok) throw new Error(`Could not load job: ${response.status}`);
    const { job } = await response.json() as { job: JobStatus };
    if (job.status === 'failed') throw new Error(job.error ?? 'Document extraction failed');
    if (job.status === 'completed') {
      return Promise.all(job.rule_ids.map(async rule => {
        const response = await fetch(base + '/api/nodes/' + encodeURIComponent(rule));
        if (!response.ok) throw new Error(`Could not load rule: ${response.status}`);
        return await response.json() as LogicNode;
      }));
    }
    await setTimeout(20);
  }
  throw new Error(`Document extraction did not finish: ${id}`);
}
