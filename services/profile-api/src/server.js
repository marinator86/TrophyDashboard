import { createServer } from 'node:http';
import { handleRequest } from './api.js';
import { assistedPage } from './assisted-page.js';
import { createAssistedSync } from './assisted-sync.js';
import { createLookups } from './lookups.js';

export function createProfileServer(env, lookups = createLookups(env)) {
  const sync = createAssistedSync(env, lookups.importProfile);
  const server = createServer(async (incoming, outgoing) => {
    try {
      const request = {
        url: new URL(incoming.url, 'http://localhost').href,
        method: incoming.method,
        headers: new Headers(incoming.headers),
      };
      const response = sync && request.method === 'GET' && new URL(request.url).pathname === '/'
        ? assistedPage(sync.status(), env.ASSISTED_BROWSER_URL)
        : await handleRequest(request, env, lookups);
      const body = Buffer.from(await response.arrayBuffer());
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(body);
    } catch {
      outgoing.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      outgoing.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'The service could not process the request.' } }));
    }
  });
  server.once('listening', () => sync?.start());
  server.once('close', () => {
    if (sync) void sync.stop().finally(() => lookups.close());
    else lookups.close();
  });
  return server;
}

if (import.meta.main) {
  const server = createProfileServer(process.env);
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 8787);
  server.listen(port, host, () => console.log(`Profile API listening on http://${host}:${server.address().port}`));
  process.once('SIGINT', () => server.close());
  process.once('SIGTERM', () => server.close());
}
