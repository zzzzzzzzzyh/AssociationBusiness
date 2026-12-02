# @logic-index/core

TypeScript ESM knowledge-base loading, validation, retrieval and rule publication.
Uses Node's built-in `node:sqlite`; no native addons or C++ toolchain are needed.

```ts
import { LogicIndexEngine, SqliteIndexStore } from '@logic-index/core';

const engine = new LogicIndexEngine(
  '/path/to/knowledge-base',
  new SqliteIndexStore('/path/to/index.sqlite'),
);
await engine.rebuildFromWorkspace();
const result = await engine.queryNodesWithContext({
  query: '开票主体',
  tags: ['invoice'],
});
console.log(result.nodes, result.conflicts);
engine.close();
```

For a shared rule pack, use `RuleWorkspace.initialize()` on startup and
`RuleWorkspace.rebuild()` to regenerate indexes from SQLite. Publication updates
the rule version and its indexes in one transaction and exports the active
manifest to `generated/manifest.json`. SQLite stores both current rules and drafts.
Initialization creates an empty rule database with the default layer.

`searchRules()` matches query, tags and code paths against published rules. Applicability and
constraints are written in the rule body. The limit applies to ranked seeds, with
eligible global cards and one-hop neighbors included afterward. Dependencies
expand in their declared direction. Conflicts expand in both directions and
include the published cards and both layer priorities. `getRules()` reads active
cards by ID and optionally expands their one-hop neighbors.

`lookupByTags()` returns active cards from all layers.
Use `includeGlobal: false` to exclude global cards.

In `logic-index.config.json`, `model.enabled` controls all model calls. Configure
chat with `chatBaseUrl`, `chatApiKey` and `chatModel`, and vector search with
`embeddingBaseUrl`, `embeddingApiKey` and `embeddingModel`. Control them separately
with `chatEnabled` and `embeddingEnabled`. Legacy shared connection settings remain
the default until a model-specific connection is configured. No configuration disables network
calls. Enabled embedding configurations surface provider errors instead of silently
replacing a working index with missing vectors. API keys are persisted as supplied;
keep local model settings out of source control.

Build compiles `src/` to `dist/`; test compilation separately emits a self-contained
source/test graph under `dist/src/` and `dist/test/`. Public exports always reference
`dist/index.js` and `dist/index.d.ts`.
