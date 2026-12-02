import { strToU8, Unzip, UnzipInflate, zipSync } from 'fflate';
import { parse, stringify } from 'yaml';
import { parseRuleMarkdown, ruleMarkdown } from './loader.js';
import { LayersConfigFileSchema, type LayersConfigFile, type LogicNode } from './types.js';
import { RuleWorkspaceError } from './workspace.js';

const PACK_VERSION = 1;
export const EXCHANGE_LIMIT = 20 * 1024 * 1024;
const FILE_LIMIT = 10_000;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const rulePath = /^rules\/([\w-]+)\/([\w-]+)\.md$/;
const configPath = 'layers.config.yaml';
const formatPath = 'manifest.json';

export function encodeRulePack(config: LayersConfigFile, rules: LogicNode[]) {
  const entries: Record<string, Uint8Array> = {
    [formatPath]: strToU8(JSON.stringify({ format: 'logic-index-rule-pack', version: PACK_VERSION }, null, 2) + '\n'),
    [configPath]: strToU8(stringify(config)),
  };
  for (const rule of rules) entries[`rules/${rule.layer}/${rule.id}.md`] = strToU8(ruleMarkdown(rule));
  if (Object.keys(entries).length > FILE_LIMIT || Object.values(entries).reduce((size, bytes) => size + bytes.length, 0) > EXCHANGE_LIMIT) {
    throw new RuleWorkspaceError(413, 'Rule pack exceeds the exchange size limit');
  }
  const zip = zipSync(entries);
  if (zip.length > EXCHANGE_LIMIT) throw new RuleWorkspaceError(413, 'Rule pack ZIP exceeds 20 MB');
  return zip;
}

// Process in bounded chunks and keep entries in memory. Archive paths are never written to disk.
function unzipRulePack(bytes: Uint8Array) {
  // A complete version-1 pack has a standard end-of-central-directory record.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 22 - 65535); end--) {
    if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
  }
  if (end < Math.max(0, bytes.length - 22 - 65535) || view.getUint32(end + 4, true) !== 0 ||
      view.getUint32(end + 12, true) + view.getUint32(end + 16, true) !== end) {
    throw new Error('Incomplete or unsupported ZIP archive');
  }
  const count = view.getUint16(end + 10, true);
  if (count > FILE_LIMIT) throw new Error('Rule pack contains too many files');
  const files = new Map<string, string>();
  const names = new Set<string>();
  const decoder = new Unzip(file => {
    if (!rulePath.test(file.name) && file.name !== configPath && file.name !== formatPath) {
      throw new Error(`Unexpected ZIP entry: ${file.name}`);
    }
    if (names.has(file.name)) throw new Error(`Duplicate ZIP entry: ${file.name}`);
    names.add(file.name);
    if (names.size > FILE_LIMIT) throw new Error('Rule pack contains too many files');
    const chunks: Uint8Array[] = [];
    let length = 0;
    file.ondata = (error, data, final) => {
      if (error) throw error;
      unpacked += data.length;
      if (unpacked > EXCHANGE_LIMIT) throw new RuleWorkspaceError(413, 'Expanded rule pack exceeds 20 MB');
      length += data.length;
      chunks.push(data);
      if (final) {
        if (file.originalSize !== undefined && file.originalSize !== length) throw new Error('Invalid ZIP entry size');
        files.set(file.name, utf8.decode(Buffer.concat(chunks, length)));
      }
    };
    file.start();
  });
  let unpacked = 0;
  decoder.register(UnzipInflate);
  for (let offset = 0; offset < bytes.length; offset += 4096) {
    decoder.push(bytes.subarray(offset, offset + 4096), offset + 4096 >= bytes.length);
  }
  if (files.size !== names.size || files.size !== count) throw new Error('Incomplete ZIP archive');
  return files;
}

export function decodeRuleExchange(filename: string, bytes: Uint8Array): { rules: LogicNode[]; config?: LayersConfigFile } {
  if (bytes.length > EXCHANGE_LIMIT) throw new RuleWorkspaceError(413, 'Rule import exceeds 20 MB');
  try {
    if (/\.md$/i.test(filename)) return { rules: [parseRuleMarkdown(utf8.decode(bytes))] };
    if (!/\.zip$/i.test(filename)) throw new Error('Expected a structured .md file or a LogicIndexEngine .zip');
    const entries = unzipRulePack(bytes);
    const format = JSON.parse(entries.get(formatPath) ?? 'null');
    if (format?.format !== 'logic-index-rule-pack' || format.version !== PACK_VERSION) {
      throw new Error('Unsupported rule pack format or version');
    }
    const config = LayersConfigFileSchema.parse(parse(entries.get(configPath) ?? ''));
    const rules = [];
    for (const [name, text] of entries) {
      const match = rulePath.exec(name);
      if (!match) continue;
      const rule = parseRuleMarkdown(text);
      if (rule.layer !== match[1] || rule.id !== match[2]) throw new Error(`Rule metadata does not match ${name}`);
      if (!config.layers.some(layer => layer.id === rule.layer)) throw new Error(`Missing layer definition for ${name}`);
      rules.push(rule);
    }
    return { rules, config };
  } catch (error) {
    if (error instanceof RuleWorkspaceError) throw error;
    throw new RuleWorkspaceError(400, error instanceof Error ? error.message : String(error));
  }
}
