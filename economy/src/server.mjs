import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { link, lstat, open, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  activateWorkspace,
  assessFixtureChapter,
  assessWorkspace,
  buildWorkspace,
  createDerivationPrompt,
  deriveWorkspace,
  diffWorkspace,
  inspectWorkspace,
  listSavedProposals,
  replaySavedInput,
  restoreWorkspace,
  saveOwnerRule,
  workspaceStatus,
} from './operator.mjs';
import {
  EconomyConfigError,
  prepareRuntimeRoot,
  readPrivateFile,
} from './config.mjs';
import { OperatorError } from './operator.mjs';

const WEB_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web');
const SESSION_COOKIE = 'ws_economy_session';
const SESSION_TTL_MS = 60 * 60 * 1000;
const MAX_BODY_BYTES = 2 * 1024 * 1024 + 16 * 1024;

const MIME = {
  '/': 'text/html; charset=utf-8',
  '/app.js': 'text/javascript; charset=utf-8',
  '/styles.css': 'text/css; charset=utf-8',
};

function sendJson(response, status, value, extraHeaders = {}) {
  const bytes = Buffer.from(JSON.stringify(value), 'utf8');
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': bytes.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    ...extraHeaders,
  });
  response.end(bytes);
}

function cookieValue(header, name) {
  if (typeof header !== 'string') return undefined;
  for (const item of header.split(';')) {
    const [key, ...rest] = item.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return undefined;
}

function cleanSessions(sessions, now = Date.now()) {
  for (const [token, expires] of sessions) {
    if (expires <= now) sessions.delete(token);
  }
  while (sessions.size > 64) sessions.delete(sessions.keys().next().value);
}

function publicError(error) {
  if (error instanceof OperatorError) return { status: error.status, message: error.message };
  if (error instanceof EconomyConfigError) return { status: 400, message: error.message };
  return { status: 500, message: 'Economy operator request failed' };
}

async function requestJson(request, maximum = MAX_BODY_BYTES) {
  const declaredLength = Number(request.headers['content-length'] ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > maximum) {
    throw new OperatorError('Request body exceeds the supported size', 413);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximum) throw new OperatorError('Request body exceeds the supported size', 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new OperatorError('Request body must be valid JSON');
  }
}

function requireSameOrigin(request, expectedOrigin) {
  if (request.headers.origin !== expectedOrigin) {
    throw new OperatorError('Same-origin validation failed', 403);
  }
  const fetchSite = request.headers['sec-fetch-site'];
  if (fetchSite !== undefined && fetchSite !== 'same-origin') {
    throw new OperatorError('Same-origin validation failed', 403);
  }
  if (!/^application\/json(?:\s*;|$)/iu.test(request.headers['content-type'] ?? '')) {
    throw new OperatorError('JSON content type is required', 415);
  }
}

async function readUiAccessToken(roots) {
  const target = path.join(roots.state, 'ui-access-token');
  let stat;
  try {
    stat = await lstat(target);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw new EconomyConfigError('UI access token cannot be read');
    return null;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) {
    throw new EconomyConfigError('state/ui-access-token must be a private regular file');
  }
  const { bytes } = await readPrivateFile(roots, 'state/ui-access-token', {
    label: 'UI access token',
    maxBytes: 128,
    privateOnly: true,
  });
  const token = bytes.toString('utf8');
  if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) {
    throw new EconomyConfigError('state/ui-access-token is invalid');
  }
  return { token, path: target };
}

async function ensureUiAccessToken(root) {
  const roots = await prepareRuntimeRoot(root);
  const existing = await readUiAccessToken(roots);
  if (existing) return existing;

  const token = randomBytes(32).toString('base64url');
  const temporary = path.join(roots.state, `.ui-access-token.${process.pid}.${randomBytes(12).toString('hex')}.tmp`);
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(token, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    try {
      await link(temporary, path.join(roots.state, 'ui-access-token'));
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
    await unlink(temporary).catch(() => {});
  }
  const createdOrExisting = await readUiAccessToken(roots);
  if (!createdOrExisting) throw new EconomyConfigError('UI access token could not be initialized');
  return createdOrExisting;
}

function tokenMatches(candidate, expected) {
  if (typeof candidate !== 'string' || Buffer.byteLength(candidate, 'utf8') !== Buffer.byteLength(expected, 'utf8')) {
    return false;
  }
  return timingSafeEqual(Buffer.from(candidate, 'utf8'), Buffer.from(expected, 'utf8'));
}

async function webFile(pathname) {
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!['index.html', 'app.js', 'styles.css'].includes(file)) return null;
  return readFile(path.join(WEB_DIRECTORY, file));
}

function assertMode(value) {
  if (value !== undefined && value !== 'live' && value !== 'fixture') {
    throw new OperatorError('Workspace mode must be live or fixture');
  }
}

async function routeApi(request, response, url, root) {
  const method = request.method ?? 'GET';
  const pathname = url.pathname;
  if (method === 'GET' && pathname === '/api/status') {
    return sendJson(response, 200, await workspaceStatus(root));
  }
  if (method === 'GET' && pathname === '/api/inspect') {
    return sendJson(response, 200, await inspectWorkspace(root, { hash: url.searchParams.get('hash') ?? undefined }));
  }
  if (method === 'GET' && pathname === '/api/proposals') {
    return sendJson(response, 200, await listSavedProposals(root));
  }
  if (method !== 'POST') {
    throw new OperatorError('API route or method is not supported', 404);
  }
  requireSameOrigin(request, `http://127.0.0.1:${request.socket.localPort}`);
  const body = await requestJson(request);
  switch (pathname) {
    case '/api/build': {
      assertMode(body.mode);
      const result = await buildWorkspace(root, {
        proposalId: body.proposalId,
        mode: body.mode ?? 'live',
        chapter: body.chapter,
      });
      return sendJson(response, 200, result);
    }
    case '/api/replay': {
      if (typeof body.proposalId !== 'string') throw new OperatorError('A saved proposal id is required');
      return sendJson(response, 200, await buildWorkspace(root, { proposalId: body.proposalId }));
    }
    case '/api/replay-input': {
      return sendJson(response, 200, await replaySavedInput(root, {
        inputHash: body.inputHash,
        hash: body.hash,
        mode: body.mode,
      }));
    }
    case '/api/fixture/chapter':
      if (typeof body.chapter !== 'string') throw new OperatorError('A fixture chapter is required');
      return sendJson(response, 200, await assessFixtureChapter(root, body.chapter));
    case '/api/assess': {
      assertMode(body.mode);
      if (body.mode === 'fixture') {
        return sendJson(response, 200, await assessFixtureChapter(root, body.chapter ?? 'baseline'));
      }
      return sendJson(response, 200, await assessWorkspace(root, body.request, { hash: body.hash }));
    }
    case '/api/diff': {
      assertMode(body.mode);
      if (typeof body.beforeHash !== 'string' || typeof body.afterHash !== 'string') {
        throw new OperatorError('Both catalogue hashes are required');
      }
      return sendJson(response, 200, await diffWorkspace(root, body.beforeHash, body.afterHash, {
        mode: body.mode ?? 'live',
      }));
    }
    case '/api/derive-prompt': {
      const record = await createDerivationPrompt(root, { itemIds: body.itemIds });
      return sendJson(response, 200, {
        promptId: record.id,
        snapshotHash: record.snapshotHash,
        itemCount: record.itemCount,
        itemIds: record.itemIds,
        recipeEvidenceCount: record.recipeEvidenceCount,
        anchorValueCount: record.anchorValueCount,
        acquisitionObservationCount: record.acquisitionObservationCount,
        taxonomyNodeCount: record.taxonomyNodeCount,
        evidenceHash: record.evidenceHash,
        prompt: record.prompt,
      });
    }
    case '/api/derive': {
      if (typeof body.responseText !== 'string') throw new OperatorError('A saved model response is required');
      return sendJson(response, 200, await deriveWorkspace(root, {
        responseText: body.responseText,
        promptId: body.promptId,
      }));
    }
    case '/api/activate':
      if (typeof body.hash !== 'string') throw new OperatorError('A catalogue hash is required');
      return sendJson(response, 200, await activateWorkspace(root, body.hash));
    case '/api/owner-rule':
      return sendJson(response, 200, await saveOwnerRule(root, body));
    case '/api/restore':
      return sendJson(response, 200, await restoreWorkspace(root, body.activationId));
    default:
      throw new OperatorError('API route is not supported', 404);
  }
}

export function createEconomyServer({ root, port = 0 } = {}) {
  if (typeof root !== 'string' || !root) throw new TypeError('An economy runtime root is required');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError('Port must be between 0 and 65535');
  const sessions = new Map();
  let accessToken;
  const server = createServer(async (request, response) => {
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new OperatorError('Loopback server is unavailable', 503);
      const expectedHost = `127.0.0.1:${address.port}`;
      if (request.headers.host !== expectedHost) {
        throw new OperatorError('Loopback host validation failed', 421);
      }
      const url = new URL(request.url ?? '/', `http://${expectedHost}`);
      if (url.pathname === '/session') {
        if (request.method !== 'POST') throw new OperatorError('Session route is read-only except for POST', 405);
        requireSameOrigin(request, `http://127.0.0.1:${address.port}`);
        const body = await requestJson(request, 4096);
        await server.ready;
        if (!tokenMatches(body?.token, accessToken)) {
          throw new OperatorError('Operator authorization failed', 401);
        }
        cleanSessions(sessions);
        const session = randomBytes(32).toString('base64url');
        sessions.set(session, Date.now() + SESSION_TTL_MS);
        return sendJson(response, 200, { authenticated: true }, {
          'set-cookie': `${SESSION_COOKIE}=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600`,
        });
      }
      if (url.pathname === '/' || url.pathname === '/app.js' || url.pathname === '/styles.css') {
        if (request.method !== 'GET') throw new OperatorError('Static files are read-only', 405);
        const bytes = await webFile(url.pathname);
        if (!bytes) throw new OperatorError('Not found', 404);
        response.writeHead(200, {
          'content-type': MIME[url.pathname],
          'content-length': bytes.length,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'x-frame-options': 'DENY',
          'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        });
        response.end(bytes);
        return;
      }
      if (!url.pathname.startsWith('/api/')) throw new OperatorError('Not found', 404);
      cleanSessions(sessions);
      const token = cookieValue(request.headers.cookie, SESSION_COOKIE);
      if (!token || !sessions.has(token)) throw new OperatorError('Operator session is required', 401);
      if (request.method === 'POST') {
        requireSameOrigin(request, `http://127.0.0.1:${address.port}`);
      }
      await routeApi(request, response, url, root);
    } catch (error) {
      const publicResult = publicError(error);
      if (!response.headersSent) sendJson(response, publicResult.status, { error: publicResult.message });
      else response.destroy();
    }
  });
  server.on('clientError', (_error, socket) => {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });
  server.ready = ensureUiAccessToken(root).then(({ token, path: tokenPath }) => {
    accessToken = token;
    server.uiAccessTokenPath = tokenPath;
  });
  return server;
}

export async function startEconomyServer({ root, port = 8765 } = {}) {
  const server = createEconomyServer({ root, port });
  await server.ready;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    server,
    url: `http://127.0.0.1:${address.port}/`,
    accessTokenPath: server.uiAccessTokenPath,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

function parseFlags(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!flag.startsWith('--')) throw new Error('Unexpected server argument');
    const key = flag.slice(2);
    if (!['root', 'port'].includes(key)) throw new Error('Unsupported server flag');
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for --${key}`);
    options[key] = value;
    index += 1;
  }
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    const flags = parseFlags(process.argv.slice(2));
    if (!flags.root) throw new Error('--root is required');
    const port = flags.port === undefined ? 8765 : Number(flags.port);
    const { url, accessTokenPath } = await startEconomyServer({ root: flags.root, port });
    process.stdout.write(`Private economy operator listening at ${url}\nAccess token file: ${accessTokenPath}\n`);
  } catch {
    process.stderr.write('ERROR: Could not start the private loopback economy operator; use --root ROOT [--port PORT].\n');
    process.exitCode = 1;
  }
}
