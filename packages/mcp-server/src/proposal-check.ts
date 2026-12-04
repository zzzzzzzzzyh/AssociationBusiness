import { EmbeddingClient, loadModelConfig, tokenizeSearch, type LogicIndexEngine, type RuleMatch } from '@logic-index/core';

function terms(text: string) {
  return new Set(tokenizeSearch(text).filter(word => word.length > 1));
}

function similarity(a: Set<string>, b: Set<string>) {
  let shared = 0;
  for (const term of a) if (b.has(term)) shared++;
  return shared ? shared / Math.sqrt(a.size * b.size) : 0;
}

export async function findProposalMatches(
  engine: LogicIndexEngine, input: { layer: string; title: string; body: string; tags: string[] },
): Promise<RuleMatch[]> {
  const scope = { layers: [input.layer] };
  if (!engine.store.hasPublished(scope)) return [];
  let vector: Float32Array | null = null;
  try {
    const embeddings = new EmbeddingClient(await loadModelConfig(engine.rootDir));
    if (embeddings.enabled) {
      vector = await embeddings.embed(input.title + '\n' + input.body, AbortSignal.timeout(3000));
    }
  } catch {
    // Review can continue with local text search when the optional provider is unavailable.
  }
  const title = terms(input.title), body = terms(input.body);
  return engine.store.readSnapshot(() => {
    const vectorIds = vector ? engine.store.vectorSearch(vector, 0.89, scope).slice(0, 5) : [];
    const ids = [...new Set([
      ...engine.store.search(input.title + ' ' + input.body.slice(0, 1200), scope).slice(0, 20),
      ...engine.store.lookupTags(input.tags, scope).slice(0, 20),
      ...vectorIds,
    ])];
    const semantic = new Set(vectorIds);
    return engine.store.publishedNodes(scope, ids).flatMap(rule => {
      const topic = similarity(title, terms(rule.title));
      const content = similarity(body, terms(rule.body));
      const sharesTag = rule.tags.some(tag => input.tags.includes(tag));
      const nearbyText = topic >= 0.75 || content >= 0.82 || (sharesTag && topic >= 0.55 && content >= 0.6);
      if (!nearbyText && !semantic.has(rule.id)) return [];
      return [{ id: rule.id, match: (semantic.has(rule.id) ? 'vector' : 'text') as RuleMatch['match'],
        score: 2 * topic + content + Number(semantic.has(rule.id)) }];
    }).sort((a,b) => b.score-a.score || a.id.localeCompare(b.id)).slice(0,5).map(({id,match}) => ({id,match}));
  });
}
