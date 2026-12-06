import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { loadMcpConfig, McpServerConfig } from './config.js';

export interface McpToolInfo {
  server: string;
  name: string;
  qualifiedName: string;
  description: string;
  inputSchema: unknown;
}

export interface OpenRouterTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: unknown;
  };
}

interface ConnectedServer {
  name: string;
  client: Client;
  tools: McpToolInfo[];
}

const STDIO_CONNECT_TIMEOUT_MS = 10_000;
const HTTP_CONNECT_TIMEOUT_MS = 35_000;
const CALL_TIMEOUT_MS = 60_000;
const RETRY_COOLDOWN_MS = 30_000;
const MAX_TOOL_NAME = 64;

function sanitizeToolName(server: string, tool: string): string {
  return `${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_TOOL_NAME);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) =>
      setTimeout(() => reject(new Error(`Timeout de ${ms} ms en ${label}`)), ms).unref(),
    ),
  ]);
}

class McpManager {
  private servers = new Map<string, ConnectedServer>();
  private configuredServers: Array<[string, McpServerConfig]> = [];
  private permanentlyFailed = new Set<string>();
  private lastRetryAt = new Map<string, number>();
  private tools: McpToolInfo[] = [];
  private allow: string[] = ['*'];
  private deny: string[] = [];
  private serverPolicies = new Map<string, { allow?: string[]; deny?: string[] }>();
  private initPromise: Promise<void> | null = null;
  private retryPromise: Promise<void> | null = null;

  private patternMatches(pattern: string, toolName: string): boolean {
    const regex = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    return regex.test(toolName);
  }

  private isAllowed(tool: McpToolInfo): boolean {
    // 1) Denegación global (afecta a todos los servidores).
    if (this.deny.some((pattern) => this.patternMatches(pattern, tool.name))) return false;

    // 2) Política del servidor: `allow` actúa como lista blanca cerrada.
    const serverPolicy = this.serverPolicies.get(tool.server);
    if (serverPolicy) {
      if (serverPolicy.deny?.some((pattern) => this.patternMatches(pattern, tool.name))) return false;
      if (serverPolicy.allow && !serverPolicy.allow.includes('*')) {
        if (!serverPolicy.allow.some((pattern) => this.patternMatches(pattern, tool.name))) return false;
      }
    }

    // 3) Lista blanca global.
    if (this.allow.includes('*')) return true;
    return this.allow.some((pattern) => this.patternMatches(pattern, tool.name));
  }

  async init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.connectAll();
    }
    return this.initPromise;
  }

  private async connectAll(): Promise<void> {
    const config = loadMcpConfig();
    this.allow = config.policy?.allow ?? ['*'];
    this.deny = config.policy?.deny ?? [];

    const entries = Object.entries(config.servers);
    this.configuredServers = entries;
    if (entries.length === 0) {
      console.log('[MCP] Sin servidores configurados.');
      return;
    }

    for (const [name, serverConfig] of entries) {
      if (serverConfig.policy) this.serverPolicies.set(name, serverConfig.policy);
    }

    await Promise.all(entries.map(([name, serverConfig]) => this.tryConnectEntry(name, serverConfig)));

    console.log(`[MCP] Total herramientas: ${this.tools.length}`);
  }

  private isAuthFailure(detail: string): boolean {
    return /invalid access token|unauthorized|forbidden|\b401\b|\b403\b/i.test(detail);
  }

  private isTransientOrStaleSessionError(detail: string): boolean {
    return /timeout|econnreset|etimedout|econnrefused|fetch failed|network|socket|session|\b404\b|\b502\b|\b503\b|\b504\b/i.test(
      detail,
    );
  }

  private async tryConnectEntry(name: string, serverConfig: McpServerConfig): Promise<void> {
    this.lastRetryAt.set(name, Date.now());
    try {
      const connected = await this.connectServer(name, serverConfig);
      this.servers.set(name, connected);
      this.tools = this.tools.filter((t) => t.server !== name).concat(connected.tools);
      this.permanentlyFailed.delete(name);
      console.log(`[MCP] ${name}: ${connected.tools.length} herramienta(s) disponibles.`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (this.isAuthFailure(detail)) {
        this.permanentlyFailed.add(name);
      }
      console.error(`[MCP] Fallo al conectar "${name}": ${detail}`);
    }
  }

  /** Reintenta servidores con fallo transitorio (ej. cold start de n8n o MCP en la nube). */
  private async retryMissingServers(force = false): Promise<void> {
    if (this.retryPromise) return this.retryPromise;
    const now = Date.now();
    const pending = this.configuredServers.filter(([name]) => {
      if (this.servers.has(name) || this.permanentlyFailed.has(name)) return false;
      if (force) return true;
      const last = this.lastRetryAt.get(name) ?? 0;
      return now - last >= RETRY_COOLDOWN_MS;
    });
    if (pending.length === 0) return;

    this.retryPromise = Promise.all(pending.map(([name, cfg]) => this.tryConnectEntry(name, cfg)))
      .then(() => undefined)
      .finally(() => {
        this.retryPromise = null;
      });
    return this.retryPromise;
  }

  private async connectServer(name: string, config: McpServerConfig): Promise<ConnectedServer> {
    const client = new Client({ name: 'centinela', version: '1.0.0' }, { capabilities: {} });
    const connectTimeout = config.type === 'http' ? HTTP_CONNECT_TIMEOUT_MS : STDIO_CONNECT_TIMEOUT_MS;

    let transport;
    if (config.type === 'stdio') {
      if (!config.command) throw new Error('Falta "command" para servidor stdio');
      transport = new StdioClientTransport({
        command: config.command,
        args: config.args ?? [],
        env: { ...(process.env as Record<string, string>), ...(config.env ?? {}) },
      });
    } else {
      if (!config.url) throw new Error('Falta "url" para servidor http');
      transport = new StreamableHTTPClientTransport(new URL(config.url), {
        requestInit: { headers: config.headers ?? {} },
      });
    }

    await withTimeout(client.connect(transport), connectTimeout, `conexión a ${name}`);

    const listed = await withTimeout(client.listTools(), connectTimeout, `listTools de ${name}`);
    const tools: McpToolInfo[] = (listed.tools ?? []).map((tool) => ({
      server: name,
      name: tool.name,
      qualifiedName: sanitizeToolName(name, tool.name),
      description: tool.description ?? '',
      inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
    }));

    return { name, client, tools };
  }

  async listTools(): Promise<McpToolInfo[]> {
    await this.init();
    await this.retryMissingServers();
    return this.tools;
  }

  /** Herramientas en formato OpenRouter/OpenAI, filtradas por la política. */
  async getOpenRouterTools(): Promise<OpenRouterTool[]> {
    const tools = await this.listTools();
    return tools.filter((tool) => this.isAllowed(tool)).map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.qualifiedName,
        description: `[${tool.server}] ${tool.description}`.slice(0, 1024),
        parameters: tool.inputSchema,
      },
    }));
  }

  /** Ejecuta una herramienta por su nombre cualificado y devuelve texto plano. */
  async callTool(qualifiedName: string, args: Record<string, unknown>): Promise<string> {
    await this.init();

    let tool = this.tools.find((item) => item.qualifiedName === qualifiedName);
    if (!tool) {
      await this.retryMissingServers(true);
      tool = this.tools.find((item) => item.qualifiedName === qualifiedName);
    }
    if (!tool) return `ERROR: herramienta desconocida "${qualifiedName}".`;

    if (!this.isAllowed(tool)) {
      console.warn(`[MCP] Herramienta bloqueada por política: ${tool.server}/${tool.name}`);
      return `ERROR: la herramienta "${tool.name}" está bloqueada por la política de seguridad.`;
    }

    const invokeOnce = async (srv: ConnectedServer, t: McpToolInfo): Promise<string> => {
      const result = await withTimeout(
        srv.client.callTool({ name: t.name, arguments: args }),
        CALL_TIMEOUT_MS,
        `callTool ${t.name}`,
      );
      const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
      const text = content
        .map((block) => (block.type === 'text' ? (block.text ?? '') : `[${block.type}]`))
        .join('\n')
        .trim();
      const output = text || '(sin contenido)';
      return result.isError ? `ERROR: ${output}` : output;
    };

    const server = this.servers.get(tool.server);
    if (!server) return `ERROR: servidor "${tool.server}" no conectado.`;

    try {
      return await invokeOnce(server, tool);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (this.isAuthFailure(detail)) {
        this.permanentlyFailed.add(tool.server);
        this.servers.delete(tool.server);
        this.tools = this.tools.filter((t) => t.server !== tool.server);
        console.error(`[MCP] Fallo de autenticación en ${qualifiedName}:`, detail);
        return `ERROR al ejecutar "${tool.name}": ${detail}`;
      }

      const cfgEntry = this.configuredServers.find(([n]) => n === tool!.server);
      if (cfgEntry?.[1].type === 'http' && this.isTransientOrStaleSessionError(detail)) {
        console.warn(`[MCP] Sesión HTTP obsoleta o cold-start en ${tool.server}; reconectando...`);
        await server.client.close().catch(() => undefined);
        this.servers.delete(tool.server);
        await this.tryConnectEntry(tool.server, cfgEntry[1]);
        const refreshedServer = this.servers.get(tool.server);
        const refreshedTool = this.tools.find((item) => item.qualifiedName === qualifiedName);
        if (refreshedServer && refreshedTool) {
          try {
            return await invokeOnce(refreshedServer, refreshedTool);
          } catch (retryErr) {
            const retryDetail = retryErr instanceof Error ? retryErr.message : String(retryErr);
            console.error(`[MCP] Fallo tras reconectar ${qualifiedName}:`, retryDetail);
            return `ERROR al ejecutar "${tool.name}" tras reconectar: ${retryDetail}`;
          }
        }
      }

      console.error(`[MCP] Fallo en ${qualifiedName}:`, detail);
      return `ERROR al ejecutar "${tool.name}": ${detail}`;
    }
  }

  /** Herramientas permitidas por la política (diagnóstico y conteo real del bucle). */
  async listAllowedTools(): Promise<McpToolInfo[]> {
    const tools = await this.listTools();
    return tools.filter((tool) => this.isAllowed(tool));
  }

  async close(): Promise<void> {
    for (const server of this.servers.values()) {
      await server.client.close().catch(() => undefined);
    }
    this.servers.clear();
    this.configuredServers = [];
    this.permanentlyFailed.clear();
    this.lastRetryAt.clear();
    this.tools = [];
    this.serverPolicies.clear();
    this.initPromise = null;
    this.retryPromise = null;
  }
}

export const mcpManager = new McpManager();
