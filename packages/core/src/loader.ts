import { readFile, unlink } from 'node:fs/promises';
import { join, basename } from 'node:path';
import matter from 'gray-matter';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { optionalFiles, writeData } from './config.js';
import { LogicNodeFrontmatterSchema, LogicNodeSchema, type LogicNode, type LogicNodeFrontmatter } from './types.js';

export type RuleInput = LogicNodeFrontmatter & { body: string };

export async function nodeFiles(root: string, directory = 'nodes') {
  const files: string[] = [];
  for (const layer of await optionalFiles(join(root, directory))) {
    for (const file of await optionalFiles(join(root, directory, layer))) {
      if (file.endsWith('.md')) files.push(join(root, directory, layer, file));
    }
  }
  return files;
}

export function normalizeRule(input: RuleInput): LogicNode {
  const front = withLegacySource(LogicNodeFrontmatterSchema.parse(input));
  return { ...front, body: input.body.trim() };
}

function withLegacySource<T extends LogicNodeFrontmatter>(rule: T): T {
  const source = rule.citation?.source.trim();
  if (rule.provenance.source !== undefined || !source) return rule;
  return { ...rule, provenance: { ...rule.provenance, source } };
}

const olderFields = z.object({
  level: z.string().optional(),
  context_match: z.record(z.string(), z.array(z.string())).optional(),
  invariants: z.array(z.string()).optional(),
});

/** Read earlier SQLite rows and Markdown exports without losing business constraints. */
export function parseRuleData(input: unknown): LogicNode {
  const node = withLegacySource(LogicNodeSchema.parse(input));
  const older = olderFields.parse(input);
  const level = older.level?.trim();
  if (level) {
    const tag = /^(INVARIANT|HIGH_ADVICE|GUIDANCE|STYLE)$/i.test(level) ? level.toLowerCase() : level;
    if (!node.tags.includes(tag)) node.tags = [...node.tags, tag];
  }
  const conditions = Object.entries(older.context_match ?? {}).map(([field, values]) =>
    `- ${field}：${values.length ? values.join(' 或 ') : '无适用值'}`);
  const lines = new Set(node.body.split(/\r?\n/).map(line => line.trim().replace(/^[-*]\s+/, '')));
  const constraints = [...new Set(older.invariants?.map(value => value.trim()) ?? [])]
    .filter(value => value && !lines.has(value));
  const sections = [node.body.trim()];
  if (conditions.length) sections.push('### 适用条件（须全部满足）\n' + conditions.join('\n'));
  if (constraints.length) sections.push('### 规则约束\n' + constraints.map(value => '- ' + value).join('\n'));
  return { ...node, body: sections.filter(Boolean).join('\n\n') };
}

export function parseRuleMarkdown(text: string): LogicNode {
  // gray-matter removes the LF before the closing delimiter, leaving a bare CR in CRLF files.
  const parsed = matter(text, { engines: { yaml: s => parse(s + '\n') } });
  return parseRuleData({ ...parsed.data, body: parsed.content });
}

export function ruleMarkdown(input: RuleInput) {
  const front = withLegacySource(LogicNodeFrontmatterSchema.parse(input));
  return '---\n' + stringify(front) + '---\n\n' + input.body.trim() + '\n';
}

export async function loadNode(filePath: string) {
  return { ...parseRuleMarkdown(await readFile(filePath, 'utf8')), filePath };
}

export async function loadNodes(root: string, directory = 'nodes') {
  return Promise.all((await nodeFiles(root, directory)).map(loadNode));
}

export function nodeDestination(root: string, rule: RuleInput, existing?: LogicNode, directory = 'nodes') {
  return join(root, directory, rule.layer, existing?.layer === rule.layer && existing.filePath ? basename(existing.filePath) : rule.id + '.md');
}

export async function writeNode(path: string, input: RuleInput) {
  await writeData(path, ruleMarkdown(input));
  return loadNode(path);
}

export async function saveNode(root: string, input: RuleInput) {
  const front = LogicNodeFrontmatterSchema.parse(input);
  const existing = (await loadNodes(root)).find(n => n.id === front.id);
  const path = nodeDestination(root, { ...front, body: input.body }, existing);
  const saved = await writeNode(path, input);
  if (existing && existing.filePath !== path) await unlink(existing.filePath);
  return saved;
}

export async function deleteNode(root: string, id: string) {
  const node = (await loadNodes(root)).find(n => n.id === id);
  if (!node) return false;
  await unlink(node.filePath);
  return true;
}

export async function updateNodeStatus(root: string, id: string, status: LogicNode['status']) {
  const node = (await loadNodes(root)).find(n => n.id === id);
  if (!node) throw new Error(`Unknown node: ${id}`);
  return saveNode(root, { ...node, status });
}
