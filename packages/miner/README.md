# @logic-index/miner

Reusable code and policy-document mining, plus the `logic-index` CLI. Generated cards require review by default. When the target layer sets `require_review: false`, validated cards are published to the shared index. Exporting code cards to a separate `--out` directory produces drafts.

```ts
import { mineDocument, mineCode } from '@logic-index/miner';
const nodes = await mineDocument({
  filePath: './policy.md', rootDir: './knowledge', layer: 'policy-advisory',
  tags: ['membership'], sourceName: 'Membership policy',
});
```

`mineCode` accepts `dir`, `tags`, `layer`, `rootDir`, optional `sourceRoot` for repository-relative code paths, `outDir` (a nodes directory, with layer subdirectories), `tagMapOut`, and `modelConfig`. `mineDocument` accepts `filePath`, `layer`, `rootDir`, optional `tags`, `sourceName`, `maxClauses`, and `modelConfig`. Both accept an optional `dbPath` to match the Web and MCP database and return persisted `LogicNode[]`.

Without a complete enabled model configuration, no network calls occur. Code drafts use extracted state labels, guard messages, authorization markers, and test titles. These drafts cannot infer business meaning missing from source text. Configured model failures surface as errors; they do not silently fall back. When chat extraction is enabled, code rules combine caller tags with model-generated tags informed by the source signals and the target layer vocabulary. Code distillation is cached under `<rootDir>/.logic-index/miner-cache/` using signal, scope, and model settings. Duplicate rule bodies are merged. Repeated mining uses stable card IDs; existing cards are preserved on re-import.

Document extraction batches input by size. The chat model returns concise rule cards grouped by business question, with tags and supporting fragment indices. The miner validates those indices, combines manual and model tags, and records document provenance. With chat disabled, it falls back to the original clause slices. `extractDocumentClauses` returns `{ clause, text, start, end }[]`; offsets refer to the original Markdown/text string or the text produced by the Python helper. Structural filtering omits preambles and appendices; review extraction for documents with unusual layouts.

PDF/Word extraction requires Python on PATH and `python -m pip install PyMuPDF python-docx`. The packaged helper is resolved relative to the package, independently of the working directory. Markdown and text need no Python.

The installed TypeScript 7 compiler package no longer exports the legacy `ts.createSourceFile` parser. This implementation uses its `typescript/unstable/sync` native compiler API and `typescript/unstable/ast` traversal API to obtain real source ASTs. Python, Java, and Go use lightweight line-based heuristics.

CLI:

```sh
logic-index mine:code --dir ./src --source-root . --tags billing,invoice --layer business-baseline --root ./knowledge --tag-map ./.logic-index/tag-map.yaml
logic-index mine:doc --file ./policy.md --layer policy-advisory --root ./knowledge --source Policy
logic-index lint --root ./knowledge
logic-index build --root ./knowledge --db .logic-index/index.sqlite
```

`build` validates the database, regenerates its indexes, and writes `generated/manifest.json`. Relative `--db` paths resolve under `--root`. Lint failures and invalid command options exit nonzero.
