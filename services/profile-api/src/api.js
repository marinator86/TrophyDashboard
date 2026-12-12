import { timingSafeEqual } from 'node:crypto';

const sources = {
  psnprofiles: {
    enabled: 'ENABLE_PSNPROFILES',
    validId: /^[A-Za-z][A-Za-z0-9_-]{2,15}$/,
    url: id => `https://psnprofiles.com/${id}`,
  },
  steamhunters: {
    enabled: 'ENABLE_STEAMHUNTERS',
    validId: /^[0-9]{17}$/,
    url: id => `https://steamhunters.com/profiles/${id}`,
  },
};

export class LookupError extends Error {
  constructor(status, code, message, retryAfter) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function resolveProfile(env, source, id, openTab = false) {
  const adapter = sources[source];
  if (!adapter?.validId.test(id)) throw new LookupError(400, 'INVALID_PROFILE', 'Supply a valid profile ID.');
  if ((env[adapter.enabled] ?? 'true') !== 'true') {
    throw new LookupError(503, 'SOURCE_DISABLED', 'Live access has not been enabled for this source.');
  }
  const profile = { source, id, sourceUrl: adapter.url(id) };
  if (openTab) profile.openTab = true;
  return profile;
}

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store', ...headers } });
}

function failure(status, code, message, headers) {
  return json({ error: { code, message } }, status, headers);
}

function isAuthorized(request, secret) {
  const expected = new TextEncoder().encode(`Bearer ${secret}`);
  const actual = new TextEncoder().encode(request.headers.get('authorization') ?? '');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function handleRequest(request, env, lookup) {
  const url = new URL(request.url);
  if (request.method !== 'GET') {
    return failure(405, 'METHOD_NOT_ALLOWED', 'Use GET for this API.', { allow: 'GET' });
  }
  if (url.pathname === '/healthz') return json({ status: 'ok' });

  const match = /^\/v1\/(psnprofiles|steamhunters)\/profiles\/([^/]+)(\/open-tab)?$/.exec(url.pathname);
  if (!match) return failure(404, 'NOT_FOUND', 'API route not found.');
  if (!env.PROFILE_API_TOKEN) {
    return failure(503, 'AUTH_UNCONFIGURED', 'The service token has not been configured.');
  }
  if (!isAuthorized(request, env.PROFILE_API_TOKEN)) {
    return failure(401, 'UNAUTHORIZED', 'A valid bearer token is required.', {
      'www-authenticate': 'Bearer',
    });
  }

  const [, source, id, openTab] = match;
  if (url.search) {
    return failure(400, 'INVALID_PROFILE', 'Supply a valid profile ID without query parameters.');
  }

  try {
    const profile = resolveProfile(env, source, id, Boolean(openTab));
    const result = await lookup(profile);
    if (result.error) {
      const { status, code, message, retryAfter } = result.error;
      return failure(status, code, message, retryAfter ? { 'retry-after': String(retryAfter) } : {});
    }
    return json(result);
  } catch (error) {
    if (error instanceof LookupError) return failure(error.status, error.code, error.message);
    return failure(503, 'SOURCE_UNAVAILABLE', 'The profile could not be read.');
  }
}
