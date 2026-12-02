import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { LogicIndexEngine, RuleWorkspace, SqliteIndexStore, indexPath } from '@logic-index/core';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createLogicIndexMcpServer } from './server.js';

export interface LogicIndexMcpHttpOptions {
  rootDir: string;
  dbPath?: string;
  host?: string;
  port?: number;
  token?: string;
}

const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const maxRequestBytes = 1024 * 1024;

function rpcError(res: ServerResponse, status: number, code: number, message: string) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message } }));
}

function requestOrigin(req: IncomingMessage) {
  if (!req.headers.host || !/^[\w.:[\]-]+$/.test(req.headers.host)) return;
  try {
    return new URL(`http://${req.headers.host}`);
  } catch {
    return;
  }
}

function matchesToken(authorization: string | undefined, expected: Buffer) {
  if (!authorization?.startsWith('Bearer ')) return false;
  const actual = Buffer.from(authorization.slice(7));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export const mcpHttpPath = '/mcp';

export function createLogicIndexMcpHttpHandler(
  engine: LogicIndexEngine,
  workspace: RuleWorkspace,
  options: Pick<LogicIndexMcpHttpOptions, 'host' | 'token'> = {},
) {
  const token = options.token?.trim();
  const expectedToken = token ? Buffer.from(token) : undefined;
  const loopbackOnly = loopbackHosts.has(options.host ?? '127.0.0.1');
  return async (req: IncomingMessage, res: ServerResponse) => {
    if (req.url?.split('?', 1)[0] !== mcpHttpPath) return rpcError(res, 404, -32000, 'MCP endpoint is /mcp');
    if (!expectedToken && !loopbackOnly) {
      return rpcError(res, 403, -32000, 'Set LOGIC_INDEX_MCP_TOKEN to enable MCP on a non-loopback address');
    }
    const origin = requestOrigin(req);
    if (!origin || (!expectedToken && !loopbackHosts.has(origin.hostname))) {
      return rpcError(res, 403, -32000, 'Invalid Host header');
    }
    if (req.headers.origin && req.headers.origin !== origin.origin && req.headers.origin !== `https://${origin.host}`) {
      return rpcError(res, 403, -32000, 'Invalid Origin header');
    }
    if (expectedToken && !matchesToken(req.headers.authorization, expectedToken)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return rpcError(res, 401, -32000, 'MCP bearer token is missing or invalid');
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return rpcError(res, 405, -32000, 'This endpoint accepts MCP messages over POST');
    }
    if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return rpcError(res, 415, -32600, 'Content-Type must be application/json');
    }

    let mcp: Awaited<ReturnType<typeof createLogicIndexMcpServer>> | undefined;
    try {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        const buffer = Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > maxRequestBytes) {
          res.setHeader('Connection', 'close');
          return rpcError(res, 413, -32600, 'MCP request exceeds 1 MB');
        }
        chunks.push(buffer);
      }
      let message: unknown;
      try {
        message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return rpcError(res, 400, -32700, 'Invalid JSON');
      }
      if (res.destroyed) return;
      mcp = await createLogicIndexMcpServer({ rootDir: engine.rootDir, engine }, workspace);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      const close = () => { void mcp?.close().catch(error => console.error('Failed to close MCP request:', error)); };
      res.once('close', close);
      if (res.destroyed) return close();
      await mcp.connect(transport);
      await transport.handleRequest(req, res, message);
    } catch (error) {
      console.error('MCP HTTP request failed:', error);
      if (!res.headersSent && !res.destroyed) rpcError(res, 500, -32603, 'Internal MCP server error');
      else if (!res.writableEnded) res.destroy();
      await mcp?.close().catch(closeError => console.error('Failed to close MCP request:', closeError));
    }
  };
}

export async function createLogicIndexMcpHttpServer(options: LogicIndexMcpHttpOptions) {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 3722;
  if (!loopbackHosts.has(host) && !options.token?.trim()) {
    throw new Error('Set LOGIC_INDEX_MCP_TOKEN before listening on a non-loopback address');
  }
  const rootDir = resolve(options.rootDir);
  const engine = new LogicIndexEngine(rootDir, new SqliteIndexStore(indexPath(rootDir, options.dbPath)));
  const workspace = new RuleWorkspace(engine);
  try {
    await workspace.initialize();
  } catch (error) {
    engine.close();
    throw error;
  }
  const server = createServer(createLogicIndexMcpHttpHandler(engine, workspace, { host, token: options.token }));
  server.once('close', () => engine.close());
  try {
    await new Promise<void>((ready, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        ready();
      });
    });
  } catch (error) {
    engine.close();
    throw error;
  }
  return server;
}
