/* eslint-disable max-classes-per-file */
import { createHash, timingSafeEqual } from 'crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import log from 'electron-log/main';
import zodToJsonSchema from 'zod-to-json-schema';
import { z, ZodError, ZodTypeAny } from 'zod/v3';

/**
 * A stateless Model Context Protocol server over Streamable HTTP. It only offers tools, so every
 * request is answered with a single JSON response and there are no sessions or event streams.
 * https://modelcontextprotocol.io/specification/2025-11-25/basic/transports
 */

export type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface McpTool {
  name: string;
  title: string;
  description: string;
  input: ZodTypeAny;
  call: (args: unknown) => Promise<McpContent[]>;
  /** Tools are read-only unless they say what they change */
  changes?: { destructive: boolean; idempotent: boolean };
}

/** Validates the arguments before they reach the tool */
export function defineTool<T extends ZodTypeAny>(
  tool: Omit<McpTool, 'input' | 'call'> & {
    input: T;
    call: (args: z.infer<T>) => Promise<McpContent[]>;
  },
): McpTool {
  return { ...tool, call: async (args) => tool.call(tool.input.parse(args)) };
}

type Params = Record<string, unknown> | undefined;

export interface McpServerOptions {
  port: number;
  token: string;
  version: string;
  instructions: string;
  tools: McpTool[];
}

/** An error whose message is meant for the agent */
export class McpToolError extends Error {}

const HOST = '127.0.0.1';
const PATH = '/mcp';
const MAX_BODY_BYTES = 1024 * 1024;
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const LOCAL_HOSTS = ['127.0.0.1', 'localhost'];

const ErrorCode = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
};

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: number = ErrorCode.invalidRequest,
  ) {
    super(message);
  }
}

class RpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function isLocalUrl(url: string) {
  try {
    return LOCAL_HOSTS.includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

function isTokenValid(header: string | undefined, token: string) {
  // Hashing makes both sides the same length, as required by timingSafeEqual
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(header ?? ''), hash(`Bearer ${token}`));
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  // eslint-disable-next-line no-restricted-syntax
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, 'Request too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function callTool(tools: McpTool[], params: Params) {
  const tool = tools.find((t) => t.name === params?.name);
  if (!tool) {
    throw new RpcError(ErrorCode.invalidParams, `Unknown tool: ${params?.name}`);
  }
  try {
    return { content: await tool.call(params?.arguments ?? {}) };
  } catch (error) {
    // Reported as a result so that the agent sees it and can correct itself
    let message = 'The tool failed unexpectedly. Details are in the app log.';
    if (error instanceof ZodError) {
      message = error.issues
        .map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`)
        .join('\n');
    } else if (error instanceof McpToolError) {
      message = error.message;
    } else {
      log.error(`MCP tool ${tool.name} failed`, error);
    }
    return { content: [{ type: 'text', text: message }], isError: true };
  }
}

async function handleMethod(options: McpServerOptions, method: string, params: Params) {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion:
          PROTOCOL_VERSIONS.find((version) => version === params?.protocolVersion) ??
          PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'electron-dam', title: 'Electron DAM', version: options.version },
        instructions: options.instructions,
      };
    case 'ping':
      return {};
    case 'tools/list':
      return {
        tools: options.tools.map(({ name, title, description, input, changes }) => ({
          name,
          title,
          description,
          inputSchema: zodToJsonSchema(input, { $refStrategy: 'none' }),
          annotations: changes
            ? {
                title,
                readOnlyHint: false,
                destructiveHint: changes.destructive,
                idempotentHint: changes.idempotent,
                openWorldHint: false,
              }
            : { title, readOnlyHint: true, openWorldHint: false },
        })),
      };
    case 'tools/call':
      return callTool(options.tools, params);
    default:
      throw new RpcError(ErrorCode.methodNotFound, `Unknown method: ${method}`);
  }
}

function checkAccess(request: IncomingMessage, token: string) {
  // Web pages must not reach the server, even by pointing their own domain at this machine
  const { host, origin, authorization } = request.headers;
  if (!host || !isLocalUrl(`http://${host}`) || (origin !== undefined && !isLocalUrl(origin))) {
    throw new HttpError(403, 'Forbidden');
  }
  if (!isTokenValid(authorization, token)) {
    throw new HttpError(401, 'Missing or wrong token');
  }
  if (new URL(request.url ?? '', `http://${HOST}`).pathname !== PATH) {
    throw new HttpError(404, 'Not found');
  }
  if (request.method !== 'POST') {
    throw new HttpError(405, 'Method not allowed');
  }
  const version = request.headers['mcp-protocol-version'];
  if (version !== undefined && !PROTOCOL_VERSIONS.includes(version as string)) {
    throw new HttpError(400, `Unsupported protocol version: ${version}`);
  }
}

function parseMessage(body: string) {
  let message: {
    jsonrpc?: string;
    id?: string | number;
    method?: unknown;
    params?: Params;
  } | null;
  try {
    message = JSON.parse(body);
  } catch {
    throw new HttpError(400, 'Invalid JSON', ErrorCode.parse);
  }
  if (message?.jsonrpc !== '2.0') {
    throw new HttpError(400, 'Expected a single JSON-RPC 2.0 message');
  }
  return message;
}

async function handleRequest(options: McpServerOptions, req: IncomingMessage, res: ServerResponse) {
  const send = (status: number, body?: object, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(body ? JSON.stringify({ jsonrpc: '2.0', ...body }) : undefined);
  };

  let id: string | number | null = null;
  try {
    checkAccess(req, options.token);
    const message = parseMessage(await readBody(req));
    if (typeof message.method !== 'string' || message.id === undefined) {
      // Notifications and responses have nothing to answer
      send(202);
      return;
    }
    id = message.id;
    send(200, { id, result: await handleMethod(options, message.method, message.params) });
  } catch (error) {
    if (error instanceof HttpError) {
      const headers = {
        ...(error.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}),
        ...(error.status === 405 ? { Allow: 'POST' } : {}),
        Connection: 'close',
      };
      send(error.status, { id, error: { code: error.code, message: error.message } }, headers);
    } else if (error instanceof RpcError) {
      send(200, { id, error: { code: error.code, message: error.message } });
    } else {
      log.error('MCP request failed', error);
      send(500, { id, error: { code: ErrorCode.internal, message: 'Internal error' } });
    }
  }
}

export function getMcpUrl(port: number) {
  return `http://${HOST}:${port}${PATH}`;
}

export function startMcpServer(options: McpServerOptions): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      handleRequest(options, req, res).catch((error) => {
        log.error('MCP response failed', error);
        res.destroy();
      });
    });
    server.once('error', reject);
    server.listen(options.port, HOST, () => {
      server.off('error', reject);
      server.on('error', (error) => log.error('MCP server error', error));
      resolve(server);
    });
  });
}

export function stopMcpServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}
