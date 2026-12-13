import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { handleRequest, LookupError } from '../src/api.js';
import { createLookups } from '../src/lookups.js';
import { openVisibleProfile, readOpenProfile } from '../src/open-tab.js';
import { extractProfile } from '../src/profile.js';

const psn = { source: 'psnprofiles', id: 'ExamplePlayer', sourceUrl: 'https://psnprofiles.com/ExamplePlayer' };
const steam = { source: 'steamhunters', id: '76561198000000001', sourceUrl: 'https://steamhunters.com/profiles/76561198000000001' };
const env = { PROFILE_API_TOKEN: 'test-token' };
const headers = { authorization: 'Bearer test-token' };

test('the two profile routes build fixed source URLs and return normalized JSON', async () => {
  for (const profile of [psn, steam]) {
    const request = new Request(`https://api.example.test/v1/${profile.source}/profiles/${profile.id}`, { headers });
    const data = extractProfile(profile, {
      displayName: 'ExamplePlayer',
      stats: profile.source === 'psnprofiles'
        ? [{ label: 'Platinum', value: '0' }, { label: 'World rank', value: '#27,515' }]
        : [{ label: 'Achievements', value: '1,234' }, { label: 'Completed games', value: '26' }],
    });
    const response = await handleRequest(request, env, {
      lookup(requested) {
        assert.deepEqual(requested, profile);
        return { source: profile.source, data };
      },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { source: profile.source, data });
    if (profile.source === 'psnprofiles') {
      assert.equal(data.trophyCounts.platinum, 0);
      assert.equal(data.trophyCounts.gold, null);
      assert.equal(data.ranks.world, 27515);
    } else {
      assert.equal(data.steamId64, '76561198000000001');
      assert.equal(data.achievementCount, 1234);
      assert.equal(data.completedGameCount, 26);
    }
  }
});

test('auth, source flags and input validation precede browser access', async () => {
  const unexpected = () => assert.fail('Unexpected lookup or import');
  const lookups = { lookup: unexpected };
  const base = 'https://api.example.test';
  const path = '/v1/psnprofiles/profiles/ExamplePlayer';
  assert.equal((await handleRequest(new Request(`${base}/healthz`), {}, lookups)).status, 200);
  assert.equal((await handleRequest(new Request(base + path), env, lookups)).status, 401);
  assert.equal((await handleRequest(new Request(`${base}${path}/open-tab`), env, lookups)).status, 401);
  const blocked = await handleRequest(new Request(base + path, { headers }), {
    ...env, ENABLE_PSNPROFILES: 'false',
  }, lookups);
  assert.equal((await blocked.json()).error.code, 'SOURCE_DISABLED');
  for (const invalidPath of ['/v1/psnprofiles/profiles/bad%2Fname', '/v1/steamhunters/profiles/123', `${path}?url=https://other.example`]) {
    const response = await handleRequest(new Request(base + invalidPath, { headers }), env, lookups);
    assert.equal(response.status, 400);
  }
});

test('only recognized labels populate profile statistics', () => {
  const page = {
    displayName: 'ExamplePlayer',
    stats: [
      { label: 'Worldwide leaderboard position', value: '3,211' },
      { label: 'Gold', value: '25' },
      { label: 'Private profile text', value: '445' },
    ],
  };
  const data = extractProfile(psn, page);
  assert.deepEqual(data.ranks, { world: null, country: null, countryCode: null });
  assert.equal(data.trophyLevel, null);
  assert.equal(data.trophyCounts.gold, 25);
});

test('unverified identity and conflicting evidence cannot be returned as profile data', () => {
  const stats = [{ label: 'Gold', value: '25' }, { label: 'Gold', value: '70' }];
  assert.throws(() => extractProfile(psn, { displayName: 'OtherPlayer', stats }), /identity/);
  assert.throws(() => extractProfile(psn, { displayName: 'ExamplePlayer', stats }), /recognizable profile statistics/);
});

test('imports share an in-flight tab read and cache the snapshot', async () => {
  let browserCalls = 0;
  const { promise, resolve } = Promise.withResolvers();
  const lookups = createLookups({ PROFILE_DB_PATH: ':memory:', ASSISTED_CDP_HOST: 'test-browser' }, async () => {
    browserCalls += 1;
    return promise;
  });
  try {
    const first = lookups.lookup(psn);
    const duplicate = lookups.lookup(psn);
    const busy = await lookups.lookup(steam);
    assert.equal(busy.error.code, 'LOOKUP_BUSY');
    resolve({ displayName: 'ExamplePlayer', stats: [{ label: 'Gold', value: '12' }] });
    const snapshot = await first;
    assert.equal(snapshot.data.trophyCounts.gold, 12);
    assert.deepEqual(await duplicate, snapshot);
    assert.deepEqual(await lookups.lookup(psn), snapshot);
    assert.equal(browserCalls, 1);
  } finally {
    await lookups.close();
  }
});

test('the first request and the first request after 60 seconds import from the open tab', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-13T10:00:00Z') });
  const settings = { ...env, PROFILE_DB_PATH: ':memory:', ASSISTED_CDP_HOST: 'test-browser' };
  let browserCalls = 0;
  const lookups = createLookups(settings, async (host, profile) => {
    assert.equal(host, 'test-browser');
    assert.equal(profile.sourceUrl, psn.sourceUrl);
    browserCalls += 1;
    return { displayName: 'ExamplePlayer', stats: [{ label: 'Level', value: String(220 + browserCalls) }] };
  });
  try {
    const url = 'http://localhost/v1/psnprofiles/profiles/ExamplePlayer';
    const get = path => handleRequest(new Request(url + path, { headers }), settings, lookups);
    assert.equal(browserCalls, 0);
    const first = await get('');
    assert.equal(first.status, 200);
    const snapshot = await first.json();
    assert.equal(snapshot.data.trophyLevel, 221);
    t.mock.timers.tick(59_999);
    assert.deepEqual(await (await get('')).json(), snapshot);
    assert.deepEqual(await (await get('/open-tab')).json(), snapshot);
    assert.equal(browserCalls, 1);
    t.mock.timers.tick(1);
    assert.equal(browserCalls, 1);
    const refreshed = await (await get('')).json();
    assert.equal(refreshed.data.trophyLevel, 222);
    assert.equal(refreshed.fetchedAt, '2026-12-13T10:01:00.000Z');
    assert.equal(browserCalls, 2);
  } finally {
    await lookups.close();
  }
});

test('a failed refresh can return a cached snapshot until it expires or the profile becomes private', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-13T10:00:00Z') });
  let error;
  const lookups = createLookups({
    PROFILE_DB_PATH: ':memory:', ASSISTED_CDP_HOST: 'test-browser', PROFILE_CACHE_SECONDS: '10',
  }, async () => {
    if (error) throw error;
    return { displayName: 'ExamplePlayer', stats: [{ label: 'Level', value: '221' }] };
  });
  try {
    const snapshot = await lookups.lookup(psn);
    error = new LookupError(409, 'PROFILE_TAB_REQUIRED', 'The tab is closed.');
    t.mock.timers.tick(9_999);
    assert.deepEqual(await lookups.lookup(psn), snapshot);
    t.mock.timers.tick(1);
    assert.deepEqual(await lookups.lookup(psn), { ...snapshot, freshness: 'stale' });
    t.mock.timers.tick(6 * 60 * 60 * 1000);
    assert.equal((await lookups.lookup(psn)).error.code, 'PROFILE_TAB_REQUIRED');
    error = undefined;
    await lookups.lookup(psn);
    t.mock.timers.tick(10_000);
    error = new LookupError(403, 'PROFILE_PRIVATE', 'The profile is private.');
    assert.equal((await lookups.lookup(psn)).error.code, 'PROFILE_PRIVATE');
    error = new LookupError(409, 'PROFILE_TAB_REQUIRED', 'The tab is closed.');
    assert.equal((await lookups.lookup(psn)).error.code, 'PROFILE_TAB_REQUIRED');
  } finally {
    await lookups.close();
  }
});

test('visible Chromium imports both rendered profiles over CDP without reloading the tabs', {
  skip: !process.env.CDP_FIXTURE_HOST || !process.env.ASSISTED_CDP_HOST,
}, async () => {
  const pageHits = new Map();
  let cookie;
  const upstream = createServer((request, response) => {
    const path = request.url;
    if (path === '/profile-data') {
      cookie = request.headers.cookie;
      response.setHeader('content-type', 'text/html');
      return response.end('<dl><dt>Level</dt><dd>3,569</dd></dl>');
    }
    const displayName = path === '/ExamplePlayer' ? 'ExamplePlayer' : 'SteamFixture';
    pageHits.set(path, (pageHits.get(path) ?? 0) + 1);
    response.setHeader('content-type', 'text/html');
    if (path === '/ExamplePlayer') {
      response.setHeader('set-cookie', 'fixture_session=active; HttpOnly; SameSite=Strict; Path=/');
      return response.end(`<h1>${displayName}</h1><div class="profile-stats"></div>
        <script>fetch('/profile-data').then(r => r.text()).then(html => {
          document.querySelector('.profile-stats').innerHTML = html;
        });</script>`);
    }
    response.end(`<h1>${displayName}</h1><div class="profile-stats"><dl><dt>Achievements</dt><dd>12,500</dd></dl></div>`);
  });
  upstream.listen(0, '0.0.0.0');
  try {
    await once(upstream, 'listening');
    const base = `http://${process.env.CDP_FIXTURE_HOST}:${upstream.address().port}`;
    const host = process.env.ASSISTED_CDP_HOST;
    const port = process.env.ASSISTED_CDP_PORT;
    for (const profile of [psn, steam]) {
      const path = new URL(profile.sourceUrl).pathname;
      const fixture = { ...profile, sourceUrl: base + path };
      await assert.rejects(readOpenProfile(host, fixture, port), { code: 'PROFILE_TAB_REQUIRED' });
      await openVisibleProfile(host, fixture.sourceUrl, port);
      const deadline = AbortSignal.timeout(8000);
      let page;
      while (!page) {
        deadline.throwIfAborted();
        try {
          page = await readOpenProfile(host, fixture, port);
        } catch (error) {
          if (!(error instanceof LookupError) || error.status !== 409) throw error;
          await delay(100, undefined, { signal: deadline });
        }
      }
      const result = extractProfile(fixture, page);
      if (profile.source === 'psnprofiles') assert.equal(result.trophyLevel, 3569);
      else assert.equal(result.achievementCount, 12500);
      assert.deepEqual(await readOpenProfile(host, fixture, port), page);
      assert.equal(pageHits.get(path), 1);
    }
    assert.match(cookie ?? '', /fixture_session=active/);
  } finally {
    await new Promise(resolve => {
      upstream.close(resolve);
      upstream.closeAllConnections();
    });
  }
});
