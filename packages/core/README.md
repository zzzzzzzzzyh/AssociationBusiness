# @logic-index/core

TypeScript ESM knowledge-base loading, validation, retrieval and override persistence.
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
  context: { scope: 'general' },
});
console.log(result.nodes, result.conflicts);
engine.close();
```

Call `rebuildFromWorkspace()` before querying a new index and after editing source
files. Rebuild validates the workspace before replacing index contents and writes
`generated/manifest.json`. The persisted manifest contains all lifecycle states;
`getIndexManifest()` defaults to active nodes and supports context/layer filtering.

Every declared context dimension must match, including for global and graph nodes.
General query tags boost ranking without excluding other eligible cards. `limit`
applies to ranked seeds; active `global`/`global_style` cards and eligible one-hop
neighbors are returned in addition. Dependencies expand in their declared direction;
conflicts expand in both directions. Deprecated nodes are never returned, and drafts
require `includeDrafts: true`. Larger layer priorities take precedence in conflict
suggestions; both cards and full layer configurations remain in the report.

`lookupByTags()` returns active cards from explicitly opted-in layers. It returns
an array of full cards with `overrides` and `isOverridden`. Global cards are included
unless `includeGlobal: false`. Scoped overrides require matching context and, when
specified on the record, an exact `refId`. Expired overrides never apply. Files in
`overrides/` remain the source of truth and are imported on rebuild.

Optional `logic-index.config.json` accepts `{ "model": { "enabled": true,
"baseUrl": "https://provider.example/v1", "apiKey": "...",
"chatModel": "...", "embeddingModel": "..." } }`. No configuration disables network
calls. Enabled embedding configurations surface provider errors instead of silently
replacing a working index with missing vectors. API keys are persisted as supplied;
keep local model settings out of source control.

Build compiles `src/` to `dist/`; test compilation separately emits a self-contained
source/test graph under `dist/src/` and `dist/test/`. Public exports always reference
`dist/index.js` and `dist/index.d.ts`.
