import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ANDTEC_ROOT = path.resolve(__dirname, '..');
export const WORKFLOW_ROOT = process.env.ANDTEC_WORKFLOW_ROOT
  ? path.resolve(process.env.ANDTEC_WORKFLOW_ROOT)
  : path.resolve(ANDTEC_ROOT, '..');
export const TARGETS_ROOT = path.join(WORKFLOW_ROOT, 'targets');
export const BUGBOUNTY_ROOT = path.join(WORKFLOW_ROOT, 'bugbounty');
export const HUNT_REGISTRY_PATH = path.join(BUGBOUNTY_ROOT, 'hunt-registry.jsonl');
export const SKILLS_ROOT = path.join(WORKFLOW_ROOT, '.omp', 'skills');
export const MCP_JSON_PATH = path.join(WORKFLOW_ROOT, '.mcp.json');
export const DATA_DIR = path.join(ANDTEC_ROOT, 'data');
export const LOGS_DIR = path.join(DATA_DIR, 'logs');
const isTempDb = (process.env.ANDTEC_DB_PATH || '').startsWith('/tmp/');
export const CA_DIR = process.env.ANDTEC_CA_DIR
  ? path.resolve(process.env.ANDTEC_CA_DIR)
  : isTempDb
    ? `/tmp/andtec-ca-${process.pid}`
    : path.join(DATA_DIR, 'ca');
export const WEB_DIR = path.join(ANDTEC_ROOT, 'web');
export const WEB_DIST_DIR = path.join(WEB_DIR, 'dist');
export const WEB_PUBLIC_DIR = path.join(WEB_DIR, 'public');
export const LOCAL_BIN = path.join(os.homedir(), '.local', 'bin');

function parseArgs(argv) {
  const flags = { allowLan: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--allow-lan') {
      flags.allowLan = true;
    } else if (arg === '--port' && argv[i + 1]) {
      flags.port = Number(argv[++i]);
    } else if (arg === '--proxy-port' && argv[i + 1]) {
      flags.proxyPort = Number(argv[++i]);
    } else if (arg === '--oob-port' && argv[i + 1]) {
      flags.oobPort = Number(argv[++i]);
    } else if (arg === '--host' && argv[i + 1]) {
      flags.host = argv[++i];
    }
  }
  return flags;
}

const cli = parseArgs(process.argv.slice(2));
const requestedHost = cli.host || process.env.ANDTEC_HOST || '127.0.0.1';
const isLoopback = requestedHost === '127.0.0.1' || requestedHost === '::1' || requestedHost === 'localhost';

if (!isLoopback && !cli.allowLan) {
  throw new Error(`Refusing non-loopback bind "${requestedHost}" without --allow-lan flag.`);
}
if (!isLoopback && !process.env.ANDTEC_AUTH_TOKEN) {
  throw new Error('ANDTEC_AUTH_TOKEN is required when binding to a non-loopback address.');
}

export const HOST = requestedHost;
export const PORT = cli.port || Number(process.env.ANDTEC_PORT || 9787);
export const PROXY_PORT = cli.proxyPort || Number(process.env.ANDTEC_PROXY_PORT || 9788);
export const OOB_PORT = cli.oobPort || Number(process.env.ANDTEC_OOB_PORT || 9789);
export const AUTH_TOKEN = !isLoopback ? process.env.ANDTEC_AUTH_TOKEN : null;
export const VERSION = '1.1.0-flow';

export function ensureRuntimeDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  fs.mkdirSync(CA_DIR, { recursive: true });
}
