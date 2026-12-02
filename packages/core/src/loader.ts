import { readFile, unlink } from 'node:fs/promises';
import { join, basename } from 'node:path';
import matter from 'gray-matter';
import { parse, stringify } from 'yaml';
import { optionalFiles, writeData } from './config.js';
import { LogicNodeFrontmatterSchema, type LogicNode, type LogicNodeFrontmatter } from './types.js';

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

export async function loadNode(filePath: string): Promise<LogicNode> {
  const parsed = matter(await readFile(filePath, 'utf8'), { engines: { yaml: s => parse(s) } });
  const front = LogicNodeFrontmatterSchema.parse(parsed.data);
  const body = parsed.content.trim();
  return { ...front, body, filePath, summary: front.summary ?? body.replace(/\s+/g, ' ').slice(0, 200) };
}

export async function loadNodes(root: string, directory = 'nodes') {
  return Promise.all((await nodeFiles(root, directory)).map(loadNode));
}

export function nodeDestination(root: string, rule: RuleInput, existing?: LogicNode, directory = 'nodes') {
  return join(root, directory, rule.layer, existing?.layer === rule.layer ? basename(existing.filePath) : rule.id + '.md');
}

export async function writeNode(path: string, input: RuleInput) {
  const front = LogicNodeFrontmatterSchema.parse(input);
  await writeData(path, '---\n' + stringify(front) + '---\n\n' + input.body.trim() + '\n');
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

export async function loadEditableRules(root: string) {
  const published = await loadNodes(root);
  const drafts = await loadNodes(root, 'drafts');
  return [...new Map([...published, ...drafts].map(node => [node.id, node])).values()];
}
