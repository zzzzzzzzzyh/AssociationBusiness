#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { resolve, join, basename } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { SqliteIndexStore, RuleWorkspace, indexPath, decodeRuleExchange, encodeRulePack, ruleMarkdown, SafeIdSchema } from '@logic-index/core';
import { mineCode } from './code-miner.js';
import { mineDocument } from './doc-miner.js';

async function main() {
  const command = process.argv[2];
  const common = ['root', 'db'];
  const allowed: Record<string, string[]> = {
    'mine:code': [...common, 'dir', 'tags', 'layer', 'source-root', 'tag-map', 'out'],
    'mine:doc': [...common, 'file', 'layer', 'tags', 'source'],
    lint: common, build: common,
    'rules:import': [...common, 'file'],
    'rules:export': [...common, 'id', 'out'],
  };
  if (!command || !Object.hasOwn(allowed, command)) {
    throw new Error('Usage: logic-index <mine:code|mine:doc|lint|build|rules:import|rules:export> [options]');
  }
  const { values } = parseArgs({
    args: process.argv.slice(3), strict: true, allowPositionals: false,
    options: Object.fromEntries(allowed[command].map(name => [name, { type: 'string' as const }])),
  });
  const required = (name: string) => {
    const value = values[name];
    if (!value?.trim()) throw new Error(`Missing --${name}`);
    return value;
  };
  const rootDir = resolve(values.root ?? process.cwd());
  const tags = values.tags?.split(',').map(tag => tag.trim()).filter(Boolean) ?? [];
  if (command === 'mine:code') {
    required('tags');
    console.log(JSON.stringify(await mineCode({
      dir: resolve(required('dir')), tags, layer: required('layer'), rootDir,
      sourceRoot: values['source-root'], dbPath: values.db,
      tagMapOut: values['tag-map'] ? resolve(values['tag-map']) : undefined,
      outDir: values.out ? resolve(values.out) : undefined,
    })));
    return;
  }
  if (command === 'mine:doc') {
    console.log(JSON.stringify(await mineDocument({
      filePath: resolve(required('file')), layer: required('layer'), rootDir, tags,
      dbPath: values.db, sourceName: values.source,
    })));
    return;
  }
  const store = new SqliteIndexStore(indexPath(rootDir, values.db));
  const workspace = new RuleWorkspace({ rootDir, store });
  try {
    if (command === 'build') {
      const manifest = await workspace.rebuild();
      console.log(JSON.stringify({ nodes: manifest.length, manifest: join(rootDir, 'generated', 'manifest.json') }));
    } else if (command === 'rules:import') {
      const file = required('file');
      const { rules, config } = decodeRuleExchange(basename(file), await readFile(file));
      console.log(JSON.stringify(await workspace.importStructured(rules, config)));
    } else {
      await workspace.initialize();
      if (command === 'lint') {
        const result = workspace.lint();
        console.log(JSON.stringify(result, null, 2));
        if (!result.valid) process.exitCode = 1;
      } else {
        const out = required('out');
        const id = values.id === undefined ? undefined : SafeIdSchema.parse(values.id);
        if (id) await writeFile(out, ruleMarkdown(workspace.exportRule(id)));
        else {
          const { config, rules } = workspace.exportPack();
          await writeFile(out, encodeRulePack(config, rules));
        }
      }
    }
  } finally {
    store.close();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
