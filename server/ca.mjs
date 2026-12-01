import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { promisify } from 'node:util';
import { CA_DIR } from './config.mjs';

const execFileAsync = promisify(execFile);

const ROOT_KEY_NAME = 'andtec-root-ca.key.pem';
const ROOT_CERT_NAME = 'andtec-root-ca.cert.pem';
const MAX_CERT_CACHE = 256;

let cachedRoot = null;
const hostCertCache = new Map();
const inflightCerts = new Map();

export function getRootCaPaths() {
  return {
    dir: CA_DIR,
    keyPath: path.join(CA_DIR, ROOT_KEY_NAME),
    certPath: path.join(CA_DIR, ROOT_CERT_NAME),
  };
}

function sanitizeHost(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .split(':')[0];
  if (!cleaned) return 'localhost';
  if (net.isIP(cleaned)) return cleaned;
  if (/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i.test(cleaned)) {
    return cleaned;
  }
  return 'localhost';
}

export function ensureRootCa() {
  const { dir, keyPath, certPath } = getRootCaPaths();
  if (cachedRoot && fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    return cachedRoot;
  }

  fs.mkdirSync(dir, { recursive: true });
  const hasFiles =
    fs.existsSync(keyPath) &&
    fs.existsSync(certPath) &&
    fs.statSync(keyPath).size > 0 &&
    fs.statSync(certPath).size > 0;

  if (!hasFiles) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'andtec-ca-init-'));
    try {
      const cfgPath = path.join(tmpDir, 'root-ca.cnf');
      fs.writeFileSync(
        cfgPath,
        [
          '[req]',
          'distinguished_name = dn',
          'x509_extensions = v3_ca',
          'prompt = no',
          '[dn]',
          'C = US',
          'O = ANDTEC Swarm',
          'CN = ANDTEC Swarm Local Root CA',
          '[v3_ca]',
          'basicConstraints = critical,CA:TRUE',
          'keyUsage = critical,keyCertSign,cRLSign',
          'subjectKeyIdentifier = hash',
          '',
        ].join('\n'),
        'utf8',
      );
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'ec',
          '-pkeyopt',
          'ec_paramgen_curve:prime256v1',
          '-nodes',
          '-keyout',
          keyPath,
          '-out',
          certPath,
          '-days',
          '3650',
          '-config',
          cfgPath,
        ],
        { stdio: 'pipe' },
      );
      try {
        fs.chmodSync(keyPath, 0o600);
      } catch {
        // NTFS mounts may ignore POSIX chmod
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  const keyPem = fs.readFileSync(keyPath, 'utf8');
  const certPem = fs.readFileSync(certPath, 'utf8');
  const x509 = new crypto.X509Certificate(certPem);

  cachedRoot = {
    keyPath,
    certPath,
    keyPem,
    certPem,
    fingerprint256: x509.fingerprint256,
    subject: x509.subject,
    validTo: x509.validTo,
  };
  return cachedRoot;
}

export function getRootCaInfo() {
  const root = ensureRootCa();
  return {
    certPath: root.certPath,
    fingerprint256: root.fingerprint256,
    subject: root.subject,
    validTo: root.validTo,
  };
}

export function getRootCaPem() {
  return ensureRootCa().certPem;
}

export function getRootCaDer() {
  const pem = ensureRootCa().certPem;
  const b64 = pem
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\s+/g, '');
  return Buffer.from(b64, 'base64');
}

async function generateLeafCert(hostname, extraSans = []) {
  const root = ensureRootCa();
  const safeHost = sanitizeHost(hostname);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'andtec-leaf-'));
  try {
    const keyFile = path.join(tmpDir, 'leaf.key.pem');
    const csrFile = path.join(tmpDir, 'leaf.csr.pem');
    const certFile = path.join(tmpDir, 'leaf.cert.pem');
    const extFile = path.join(tmpDir, 'leaf.ext');
    const serialHex = crypto.randomBytes(12).toString('hex');

    const sanSet = new Set();
    if (net.isIP(safeHost)) {
      sanSet.add(`IP:${safeHost}`);
    } else {
      sanSet.add(`DNS:${safeHost}`);
    }
    for (const s of extraSans) {
      sanSet.add(s);
    }

    fs.writeFileSync(
      extFile,
      [
        'basicConstraints = CA:FALSE',
        'keyUsage = critical,digitalSignature,keyEncipherment',
        'extendedKeyUsage = serverAuth',
        `subjectAltName = ${[...sanSet].join(',')}`,
        '',
      ].join('\n'),
      'utf8',
    );

    await execFileAsync(
      'openssl',
      [
        'req',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-keyout',
        keyFile,
        '-out',
        csrFile,
        '-subj',
        `/CN=${safeHost}`,
      ],
      { stdio: 'pipe' },
    );

    await execFileAsync(
      'openssl',
      [
        'x509',
        '-req',
        '-in',
        csrFile,
        '-CA',
        root.certPath,
        '-CAkey',
        root.keyPath,
        '-set_serial',
        `0x${serialHex}`,
        '-out',
        certFile,
        '-days',
        '365',
        '-extfile',
        extFile,
      ],
      { stdio: 'pipe' },
    );

    const key = fs.readFileSync(keyFile, 'utf8');
    const leafCert = fs.readFileSync(certFile, 'utf8');
    const fullChain = `${leafCert.trim()}\n${root.certPem.trim()}\n`;
    const secureContext = tls.createSecureContext({ key, cert: fullChain });
    return { hostname: safeHost, key, cert: fullChain, secureContext };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function getHostCertEntry(hostname, extraSans = []) {
  const safeHost = sanitizeHost(hostname);
  const cacheKey = extraSans.length > 0 ? `${safeHost}|${extraSans.join(',')}` : safeHost;

  if (hostCertCache.has(cacheKey)) {
    const val = hostCertCache.get(cacheKey);
    hostCertCache.delete(cacheKey);
    hostCertCache.set(cacheKey, val);
    return val;
  }

  if (inflightCerts.has(cacheKey)) {
    return inflightCerts.get(cacheKey);
  }

  const promise = generateLeafCert(safeHost, extraSans)
    .then((entry) => {
      if (hostCertCache.size >= MAX_CERT_CACHE) {
        const oldest = hostCertCache.keys().next().value;
        hostCertCache.delete(oldest);
      }
      hostCertCache.set(cacheKey, entry);
      inflightCerts.delete(cacheKey);
      return entry;
    })
    .catch((err) => {
      inflightCerts.delete(cacheKey);
      throw err;
    });

  inflightCerts.set(cacheKey, promise);
  return promise;
}

export async function getHostSecureContext(hostname) {
  const entry = await getHostCertEntry(hostname);
  return entry.secureContext;
}

export function clearCaMemoryCache() {
  hostCertCache.clear();
  inflightCerts.clear();
  cachedRoot = null;
}
