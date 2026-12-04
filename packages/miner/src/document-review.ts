import { z } from 'zod';
import { EmbeddingClient, rankPublishedCandidates, tokenizeSearch, type LogicNode, type ModelConfig, type RuleInput, type RuleWorkspace } from '@logic-index/core';
import { extractJson } from './llm.js';

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const terms = (text: string) => new Set(tokenizeSearch(text).filter(term => term.length > 1));
function overlap(a: Set<string>, b: Set<string>) {
  let common = 0;
  for (const value of a) if (b.has(value)) common++;
  return a.size && b.size ? common / Math.sqrt(a.size * b.size) : 0;
}
const decisionSchema = z.object({ decisions: z.array(z.object({
  id: z.string(),
  action: z.enum(['create','skip','revise','review']),
  target_id: z.string().optional(),
  body: z.string().trim().min(1).optional(),
})) });

export async function reviewDocumentRules(
  rules: RuleInput[], workspace: RuleWorkspace,
  config: ModelConfig, signal?: AbortSignal,
) {
  const store = workspace.engine.store;
  const fresh = store.readSnapshot(() => rules.filter(rule =>
    !store.hasPublishedExact({ layers: [rule.layer] }, rule.title, rule.body.trim())));
  const duplicateIds = new Set<string>();
  const comparisons: { draft: RuleInput; candidates: LogicNode[] }[] = [];
  const embeddings = new EmbeddingClient(config);
  const vectors = new Map<string, Float32Array>();
  if (embeddings.enabled) {
    for (let offset = 0; offset < fresh.length; offset += 8) {
      const batch = fresh.slice(offset, offset + 8);
      try {
        const result = await embeddings.embedMany(batch.map(rule => rule.title + '\n' + rule.body), signal);
        batch.forEach((rule, index) => { if (result[index]) vectors.set(rule.id, result[index]); });
      } catch {
        signal?.throwIfAborted();
        break; // Text matching covers providers without batch support or unavailable embeddings.
      }
    }
  }
  for (const draft of fresh) {
    signal?.throwIfAborted();
    const vector = vectors.get(draft.id);
    const { known, semantic } = store.readSnapshot(() => {
      const scope = { layers: [draft.layer] };
      const ranked = rankPublishedCandidates(store, {
        ...scope, query: draft.title + '\n' + draft.body, tags: draft.tags, limit: 16,
      }, vector, { minimumVectorScore: 0.85 });
      return { known: store.publishedNodes(scope, ranked.ids), semantic: new Set(ranked.semantic) };
    });
    const titleText = normalize(draft.title), bodyText = normalize(draft.body);
    if (known.some(rule => normalize(rule.title) === titleText && normalize(rule.body) === bodyText)) {
      duplicateIds.add(draft.id);
      continue;
    }
    const title = terms(draft.title), body = terms(draft.body), tags = new Set(draft.tags);
    const candidates = known.flatMap(existing => {
      const headline = overlap(title, terms(existing.title));
      const text = overlap(body, terms(existing.body));
      const labels = overlap(tags, new Set(existing.tags));
      const near = titleText === normalize(existing.title) ||
        headline >= 0.6 || text >= 0.65 || (labels > 0 && (headline >= 0.45 || text >= 0.5));
      const vectorMatch = semantic.has(existing.id);
      if (!near && !vectorMatch) return [];
      return [{ rule: existing, score: 2 * headline + text + 0.2 * labels + Number(vectorMatch) }];
    }).sort((a, b) => b.score - a.score || a.rule.id.localeCompare(b.rule.id))
      .slice(0, 3).map(item => item.rule);
    if (candidates.length) comparisons.push({ draft, candidates });
  }

  const revisions = new Map<string, { target: LogicNode; body: string }>();
  const review = new Set(comparisons.map(item => item.draft.id));
  const skip = new Set<string>();
  const context = [];
  let budget = 48_000;
  for (const { draft, candidates } of comparisons) {
    const entry = {
      draft: { id: draft.id, title: draft.title, body: draft.body, tags: draft.tags },
      candidates: candidates.map(({id,title,body,tags}) => ({id,title,body,tags})),
    };
    const size = JSON.stringify(entry).length;
    if (size <= budget) {
      context.push(entry);
      budget -= size;
    }
  }
  if (context.length) {
    const response = await extractJson(config, [
      'Compare newly extracted business rules with already published candidates in the same layer.',
      'Return JSON {"decisions":[{"id":"draft ID","action":"revise","target_id":"published ID","body":"merged full rule"}]}. Give one decision per draft.',
      'Use skip only if an identified candidate already covers the same requirement, scope and exceptions. Use revise only for the same question with compatible additions, and return the full merged rule preserving all existing valid conditions and exceptions.',
      'Use create when the business question or scope is distinct. Use review when requirements conflict, scope is uncertain, or several candidates qualify. Only use supplied IDs. Use plain concise business language.',
    ].join(' '), context, decisionSchema, { timeoutMs:120_000, signal });
    const decisions = response?.decisions ?? [];
    const submitted = new Set(context.map(item => item.draft.id));
    const repeated = new Set(decisions.filter((decision, index) => decisions.findIndex(item => item.id === decision.id) !== index).map(item => item.id));
    for (const comparison of comparisons) {
      const id = comparison.draft.id;
      if (!submitted.has(id)) continue;
      const decision = decisions.find(item => item.id === id);
      if (!decision || repeated.has(id)) continue;
      const target = comparison.candidates.find(rule => rule.id === decision.target_id);
      if (decision.action === 'create') review.delete(id);
      else if (decision.action === 'skip' && target) skip.add(id);
      else if (decision.action === 'revise' && target && decision.body) revisions.set(id, { target, body: decision.body });
    }
    const counts = new Map<string, number>();
    for (const { target } of revisions.values()) counts.set(target.id, (counts.get(target.id) ?? 0) + 1);
    for (const [id, { target }] of revisions) if (counts.get(target.id)! > 1) revisions.delete(id);
  }
  return { rules: fresh.filter(rule => !skip.has(rule.id) && !duplicateIds.has(rule.id)), revisions, review };
}
