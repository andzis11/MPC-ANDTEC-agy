import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { AGENT_TOOL_DEFINITIONS, executeAgentTool } from './agent-loop.mjs';
import { importAssets } from './assets.mjs';
import { ANDTEC_ROOT, HOST, PORT, VERSION } from './config.mjs';
import { dbGet, initDb } from './db.mjs';
import { broadcast } from './events.mjs';
import { getConfirmedFindingsStats } from './findings.mjs';
import { getOobStatus } from './oob.mjs';
import { getProxyStatus } from './proxy.mjs';
import { listWorkspaces, syncAllWorkspaces } from './workspace.mjs';

const AGENT_MAP = new Map(AGENT_TOOL_DEFINITIONS.map((t) => [t.function.name, t.function]));

function makeTool(name, description, inputSchema) {
  return { name, description, inputSchema };
}

function fromAgentTool(mcpName, agentToolName) {
  const fn = AGENT_MAP.get(agentToolName);
  return makeTool(
    mcpName,
    fn?.description || mcpName,
    fn?.parameters || { type: 'object', properties: {} },
  );
}

export const MCP_TOOLS = [
  makeTool(
    'andtec_list_workspaces',
    'List all synced target workspaces in <WORKFLOW_ROOT>/targets with lane, authorization, lifecycle status, and scope summary.',
    { type: 'object', properties: {} },
  ),
  fromAgentTool('andtec_get_workspace', 'get_workspace_info'),
  fromAgentTool('andtec_check_scope', 'check_scope'),
  fromAgentTool('andtec_list_assets', 'list_assets'),
  makeTool(
    'andtec_import_assets',
    'Import and deduplicate subdomains, URLs, HAR entries, JSONL, OpenAPI/Swagger specs, Next.js _buildManifest.js, or GraphQL operations into a workspace asset table.',
    {
      type: 'object',
      properties: {
        workspaceSlug: { type: 'string' },
        content: { type: 'string', description: 'Raw plain text, HAR JSON, JSON/JSONL, OpenAPI JSON, Next.js manifest, or GraphQL operations' },
        format: { type: 'string', enum: ['auto', 'text', 'har', 'json', 'openapi', 'nextjs', 'graphql'] },
        baseUrl: { type: 'string', description: 'Optional base URL for relative OpenAPI, Next.js, or GraphQL imports' },
      },
      required: ['workspaceSlug', 'content'],
    },
  ),
  fromAgentTool('andtec_query_traffic', 'query_traffic'),
  fromAgentTool('andtec_replay_request', 'replay_request'),
  fromAgentTool('andtec_create_oob_token', 'create_oob_token'),
  fromAgentTool('andtec_poll_oob_hits', 'poll_oob_hits'),
  fromAgentTool('andtec_run_tool', 'run_tool'),
  fromAgentTool('andtec_list_findings', 'list_findings'),
  fromAgentTool('andtec_record_finding', 'record_finding'),
  fromAgentTool('andtec_calculate_cvss', 'calculate_cvss'),
  fromAgentTool('andtec_run_report_gate', 'run_report_gate'),
];

const TOOL_ALIAS = {
  andtec_get_workspace: 'get_workspace_info',
  andtec_check_scope: 'check_scope',
  andtec_list_assets: 'list_assets',
  andtec_query_traffic: 'query_traffic',
  andtec_replay_request: 'replay_request',
  andtec_create_oob_token: 'create_oob_token',
  andtec_poll_oob_hits: 'poll_oob_hits',
  andtec_run_tool: 'run_tool',
  andtec_list_findings: 'list_findings',
  andtec_record_finding: 'record_finding',
  andtec_calculate_cvss: 'calculate_cvss',
  andtec_run_report_gate: 'run_report_gate',
};

const mcpHistory = [];

function recordMcpCall(entry) {
  mcpHistory.unshift(entry);
  if (mcpHistory.length > 30) mcpHistory.length = 30;
  try {
    broadcast('mcp_call', entry);
  } catch {
    // ignore in offline stdio mode
  }
}

export function getMcpServerInfo() {
  const httpUrl = `http://${HOST}:${PORT}/mcp`;
  const scriptPath = path.join(ANDTEC_ROOT, 'server', 'mcp.mjs');
  const stdioSnippet = {
    command: 'node',
    args: ['--no-warnings=ExperimentalWarning', scriptPath, '--stdio'],
  };
  const httpSnippet = {
    type: 'http',
    url: httpUrl,
  };
  return {
    live: true,
    protocolVersion: '2024-11-05',
    httpUrl,
    stdioCommand: `node --no-warnings=ExperimentalWarning ${scriptPath} --stdio`,
    toolsCount: MCP_TOOLS.length,
    tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
    recentCalls: mcpHistory.slice(0, 20),
    snippets: {
      http: JSON.stringify({ mcpServers: { andtec: httpSnippet } }, null, 2),
      stdio: JSON.stringify({ mcpServers: { andtec: stdioSnippet } }, null, 2),
    },
  };
}

async function dispatchMcpTool(name, args = {}) {
  const started = Date.now();
  const activeWs = getProxyStatus()?.activeWorkspaceSlug || null;
  let result;
  let isError = false;

  try {
    if (name === 'andtec_list_workspaces') {
      const workspaces = listWorkspaces();
      result = {
        activeWorkspace: activeWs,
        count: workspaces.length,
        workspaces: workspaces.map((w) => ({
          slug: w.slug,
          lane: w.lane,
          mode: w.mode,
          authorization: w.authorization,
          lifecycle_status: w.lifecycle_status,
          in_scope: w.in_scope,
          out_of_scope: w.out_of_scope,
          forbidden_tools: w.forbidden_tools,
        })),
      };
    } else if (name === 'andtec_import_assets') {
      result = importAssets({
        workspaceSlug: args.workspaceSlug || activeWs || 'example-reference',
        content: args.content || '',
        format: args.format || 'auto',
        baseUrl: args.baseUrl || '',
        source: 'mcp',
      });
    } else if (TOOL_ALIAS[name]) {
      result = await executeAgentTool(TOOL_ALIAS[name], args, {
        workspaceSlug: args.workspaceSlug || args.slug || activeWs,
        agentId: 'antigravity-mcp',
        allowActiveTools: true,
      });
      if (result?.error || result?.blocked) isError = true;
    } else {
      isError = true;
      result = { error: `Unknown MCP tool "${name}"` };
    }
  } catch (err) {
    isError = true;
    result = { error: err.message };
  }

  recordMcpCall({
    tool: name,
    args,
    isError,
    durationMs: Date.now() - started,
    ts: new Date().toISOString(),
  });

  return {
    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    isError,
  };
}

export async function handleMcpJsonRpc(rpc) {
  if (!rpc || typeof rpc !== 'object') {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }

  const { id, method, params } = rpc;
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null;
  }

  const reply = (result) => (id !== undefined ? { jsonrpc: '2.0', id, result } : null);
  const replyErr = (code, message) => (id !== undefined ? { jsonrpc: '2.0', id, error: { code, message } } : null);

  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: {
          name: 'andtec-swarm',
          version: VERSION,
        },
      });

    case 'ping':
      return reply({});

    case 'tools/list':
      return reply({ tools: MCP_TOOLS });

    case 'tools/call': {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      const out = await dispatchMcpTool(toolName, toolArgs);
      return reply(out);
    }

    case 'resources/list':
      return reply({
        resources: [
          {
            uri: 'andtec://overview',
            name: 'ANDTEC Live Overview',
            description: 'Current proxy, OOB, findings, and workspace counts',
            mimeType: 'application/json',
          },
          {
            uri: 'andtec://workspaces',
            name: 'ANDTEC Workspaces',
            description: 'Canonical bug-bounty target workspaces',
            mimeType: 'application/json',
          },
        ],
      });

    case 'resources/read': {
      const uri = params?.uri;
      if (uri === 'andtec://overview') {
        const overview = {
          version: VERSION,
          proxy: getProxyStatus(),
          oob: getOobStatus(),
          findingsStats: getConfirmedFindingsStats(),
          workspacesCount: Number(dbGet('SELECT COUNT(*) AS count FROM workspaces')?.count || 0),
          assetsCount: Number(dbGet('SELECT COUNT(*) AS count FROM assets')?.count || 0),
        };
        return reply({
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(overview, null, 2) }],
        });
      }
      if (uri === 'andtec://workspaces') {
        return reply({
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(listWorkspaces(), null, 2) }],
        });
      }
      return replyErr(-32602, `Unknown resource URI: ${uri}`);
    }

    default:
      return replyErr(-32601, `Method not found: ${method}`);
  }
}

async function forwardToDaemon(httpEndpoint, msg) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(httpEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(msg),
        signal: AbortSignal.timeout(60000),
      });
      let response = null;
      if (res.status !== 202) {
        const txt = await res.text();
        if (txt) response = JSON.parse(txt);
      }
      return { forwarded: true, response };
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 350));
      }
    }
  }
  return { forwarded: false, response: null };
}

async function runStdioServer() {
  let localInitialized = false;
  let serialQueue = Promise.resolve();
  const httpEndpoint = `http://${HOST}:${PORT}/mcp`;

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  const processLine = async (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`,
      );
      return;
    }

    // Prefer live HTTP server so Web UI SSE receives real-time MCP events
    let { forwarded, response } = await forwardToDaemon(httpEndpoint, msg);

    if (!forwarded) {
      if (!localInitialized) {
        initDb();
        // Avoid triggering a heavy NTFS write-lock storm if workspaces are already synced
        const wsCount = Number(dbGet('SELECT COUNT(*) AS count FROM workspaces')?.count || 0);
        if (wsCount === 0) {
          syncAllWorkspaces();
        }
        localInitialized = true;
      }
      response = await handleMcpJsonRpc(msg);
    }

    if (response) {
      process.stdout.write(`${JSON.stringify(response)}\n`);
    }
  };

  rl.on('line', (rawLine) => {
    serialQueue = serialQueue.then(() => processLine(rawLine)).catch((err) => {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: err.message } })}\n`,
      );
    });
  });
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint && process.argv.includes('--stdio')) {
  runStdioServer();
}
