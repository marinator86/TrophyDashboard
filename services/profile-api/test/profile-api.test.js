import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { handleRequest } from '../src/api.js';
import { readBrowserProfile } from '../src/browser.js';
import { createLookups } from '../src/lookups.js';
import { mapProfileLabels } from '../src/openrouter.js';
import { extractProfile } from '../src/profile.js';
import { createProfileServer } from '../src/server.js';

const psn = { source: 'psnprofiles', id: 'ExamplePlayer', sourceUrl: 'https://psnprofiles.com/ExamplePlayer' };
const steam = { source: 'steamhunters', id: '76561198000000001', sourceUrl: 'https://steamhunters.com/profiles/76561198000000001' };
const env = { PROFILE_API_TOKEN: 'test-token' };
const headers = { authorization: 'Bearer test-token' };

test('the two profile routes build fixed source URLs and return normalized JSON', async () => {
  for (const profile of [psn, steam]) {
    const request = new Request(`https://api.example.test/v1/${profile.source}/profiles/${profile.id}`, { headers });
    const response = await handleRequest(request, env, async lookup => {
      assert.deepEqual(lookup, profile);
      const data = await extractProfile(lookup, {
        displayName: 'ExamplePlayer',
        stats: profile.source === 'psnprofiles'
          ? [{ label: 'Platinum', value: '0' }, { label: 'World rank', value: '#27,515' }]
          : [{ label: 'Achievements', value: '1,234' }, { label: 'Completed games', value: '26' }],
      });
      return { source: lookup.source, data };
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { data } = await response.json();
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
  const lookup = () => assert.fail('Unexpected browser lookup');
  const base = 'https://api.example.test';
  const path = '/v1/psnprofiles/profiles/ExamplePlayer';
  assert.equal((await handleRequest(new Request(`${base}/healthz`), {}, lookup)).status, 200);
  assert.equal((await handleRequest(new Request(base + path), env, lookup)).status, 401);
  const blocked = await handleRequest(new Request(base + path, { headers }), {
    ...env, ENABLE_PSNPROFILES: 'false',
  }, lookup);
  assert.equal((await blocked.json()).error.code, 'SOURCE_DISABLED');
  for (const invalidPath of ['/v1/psnprofiles/profiles/bad%2Fname', '/v1/steamhunters/profiles/123', `${path}?url=https://other.example`]) {
    const response = await handleRequest(new Request(base + invalidPath, { headers }), env, lookup);
    assert.equal(response.status, 400);
  }
});

test('the model can map an unfamiliar label but cannot supply the returned value', async () => {
  const page = {
    displayName: 'ExamplePlayer',
    stats: [
      { label: 'Worldwide leaderboard position', value: '3,211' },
      { label: 'Gold', value: '25' },
      { label: 'Private profile text', value: '445' },
    ],
  };
  const data = await extractProfile(psn, page, async (fields, labels) => {
    assert.ok(fields.includes('worldRank'));
    assert.deepEqual(labels, [{ index: 0, label: 'worldwide leaderboard position' }]);
    return { worldRank: 0, countryRank: 0, trophyLevel: 44 };
  });
  assert.deepEqual(data.ranks, { world: 3211, country: null, countryCode: null });
  assert.equal(data.trophyLevel, null);
  assert.equal(data.trophyCounts.gold, 25);
});

test('unverified identity and conflicting evidence cannot be returned as profile data', async () => {
  const stats = [{ label: 'Gold', value: '25' }, { label: 'Gold', value: '70' }];
  await assert.rejects(extractProfile(psn, { displayName: 'OtherPlayer', stats }), /identity/);
  await assert.rejects(extractProfile(psn, { displayName: 'ExamplePlayer', stats }), /recognizable profile statistics/);
});

test('OpenRouter requests a strict free model and rejects invalid model output', async () => {
  const labels = [{ index: 0, label: 'worldwide leaderboard position' }];
  const send = async (url, options) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'openrouter/free');
    assert.equal(body.models, undefined);
    assert.equal(body.response_format.json_schema.strict, true);
    assert.equal(body.provider.require_parameters, true);
    return Response.json({ choices: [{ message: { content: '{"worldRank":99}' } }] });
  };
  assert.equal(await mapProfileLabels('test-key', ['worldRank'], labels, send), null);
  const valid = () => Response.json({ choices: [{ message: { content: '{"worldRank":0}' } }] });
  assert.deepEqual(await mapProfileLabels('test-key', ['worldRank'], labels, valid), { worldRank: 0 });
});

test('lookups share an in-flight browser read and cache the snapshot', async () => {
  let browserCalls = 0;
  const { promise, resolve } = Promise.withResolvers();
  const lookups = createLookups({ PROFILE_DB_PATH: ':memory:' }, async () => {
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
    lookups.close();
  }
});

test('open-tab imports read the selected browser and update an existing snapshot', async () => {
  const settings = { ...env, PROFILE_DB_PATH: ':memory:', ASSISTED_CDP_HOST: 'test-browser' };
  const stats = value => ({ displayName: 'ExamplePlayer', stats: [{ label: 'Level', value }] });
  const lookups = createLookups(settings, async () => stats('220'), async (host, profile) => {
    assert.equal(host, 'test-browser');
    assert.equal(profile.sourceUrl, psn.sourceUrl);
    return stats('221');
  });
  try {
    const url = 'http://localhost/v1/psnprofiles/profiles/ExamplePlayer';
    assert.equal((await lookups.lookup(psn)).data.trophyLevel, 220);
    const response = await handleRequest(new Request(`${url}/open-tab`, { headers }), settings, lookups.lookup);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.trophyLevel, 221);
    assert.equal((await lookups.lookup(psn)).data.trophyLevel, 221);
  } finally {
    lookups.close();
  }
});

test('Chromium runs first-party profile scripts and cookies while stopping at access gates', {
  skip: !process.env.CHROMIUM_PATH && !process.env.CHROMIUM_CDP_HOST,
}, async () => {
  const requests = [];
  const cookies = new Map();
  const expectPersistence = process.env.CDP_EXPECT_PERSISTENCE === 'true';
  const savedCookie = `fixture_persistent=${randomUUID()}`;
  const upstream = createServer((request, response) => {
    requests.push(request.url);
    cookies.set(request.url, request.headers.cookie);
    if (request.url === '/ExamplePlayer') {
      const fixtureCookies = ['fixture_session=active; HttpOnly; SameSite=Strict; Path=/'];
      if (expectPersistence) fixtureCookies.push(`${savedCookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=300`);
      response.writeHead(200, {
        'content-type': 'text/html',
        'set-cookie': fixtureCookies,
      });
      return response.end('<h1>ExamplePlayer</h1><div id="stats" class="profile-stats"></div><script src="/profile.js"></script>');
    }
    if (request.url === '/profile.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' });
      return response.end(`
        document.cookie = 'fixture_script=active; SameSite=Strict; Path=/';
        fetch('/unexpected-write', { method: 'POST' }).catch(() => {});
        fetch('/profile-data').then(response => response.text()).then(html => {
          document.getElementById('stats').innerHTML = html;
        });
      `);
    }
    if (request.url === '/profile-data') {
      response.writeHead(200, { 'content-type': 'text/html' });
      return response.end('<ul class="profile-bar"><span id="bar-country" class="round-flags fr"></span><div class="level-box"><span>3,569</span></div><li class="platinum">0</li></ul><a href="/leaderboard/all?h=ExamplePlayer">5<span>World Rank</span></a><a href="/leaderboard/all/fr?h=ExamplePlayer">1<span>Country Rank</span></a>');
    }
    if (request.url === '/SecondPlayer') {
      response.writeHead(200, {
        'content-type': 'text/html',
        'set-cookie': 'fixture_persistent=; Path=/; Max-Age=0',
      });
      return response.end('<h1>SecondPlayer</h1><div class="profile-stats"><dl><dt>Level</dt><dd>222</dd></dl></div>');
    }
    if (request.url === '/Redirect') {
      response.writeHead(302, { location: '/unexpected' });
      return response.end();
    }
    if (request.url === '/Challenge') {
      response.writeHead(200, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' });
      return response.end('<h1>Verify you are human</h1><script src="/unexpected.js"></script>');
    }
    if (request.url === '/Blocked') {
      response.writeHead(403, { 'content-type': 'text/html' });
      return response.end('<h1>Access denied</h1>');
    }
    if (request.url === '/PrivatePlayer') {
      response.writeHead(200, { 'content-type': 'text/html' });
      return response.end('<title>PrivatePlayer’s PSN Profile</title><ul class="profile-bar"><span class="username">PrivatePlayer</span><li class="platinum">0</li></ul><h2>This profile is probably private</h2>');
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    return response.end('<h1>SteamFixture</h1><div class="profile-header"><table><tr><th>Achievements</th><td>12,500</td></tr></table></div>');
  });
  const settings = {
    ...process.env, ...env, PROFILE_DB_PATH: ':memory:',
    ENABLE_PSNPROFILES: 'true', ENABLE_STEAMHUNTERS: 'true',
    ASSISTED_PSN_ONLINE_ID: '', ASSISTED_STEAM_ID64: '',
  };
  const fixtureHost = process.env.CDP_FIXTURE_HOST || '127.0.0.1';
  const lookups = createLookups(settings, (executable, profile, endpoint) => readBrowserProfile(executable, {
    ...profile,
    sourceUrl: `http://${fixtureHost}:${upstream.address().port}${new URL(profile.sourceUrl).pathname}`,
  }, endpoint));
  const api = createProfileServer(settings, lookups);
  upstream.listen(0, fixtureHost === '127.0.0.1' ? fixtureHost : '0.0.0.0');
  api.listen(0, '127.0.0.1');
  try {
    await Promise.all([once(upstream, 'listening'), once(api, 'listening')]);
    const base = `http://127.0.0.1:${api.address().port}`;
    const psnPath = '/v1/psnprofiles/profiles/ExamplePlayer';
    assert.equal((await fetch(base + '/healthz')).status, 200);
    assert.equal((await fetch(base + psnPath)).status, 401);
    const first = await (await fetch(base + psnPath, { headers })).json();
    assert.equal(first.data?.trophyLevel, 3569, JSON.stringify(first));
    assert.equal(first.data.trophyCounts.platinum, 0);
    assert.deepEqual(first.data.ranks, { world: 5, country: 1, countryCode: 'FR' });
    assert.match(cookies.get('/profile-data') ?? '', /fixture_session=active/);
    assert.match(cookies.get('/profile-data') ?? '', /fixture_script=active/);
    assert.deepEqual(await (await fetch(base + psnPath, { headers })).json(), first);
    const steamData = await (await fetch(`${base}/v1/steamhunters/profiles/${steam.id}`, { headers })).json();
    assert.equal(steamData.data?.achievementCount, 12500, JSON.stringify(steamData));
    assert.equal(cookies.get(`/profiles/${steam.id}`), undefined);
    if (expectPersistence) {
      const second = await (await fetch(base + '/v1/psnprofiles/profiles/SecondPlayer', { headers })).json();
      assert.equal(second.data?.trophyLevel, 222, JSON.stringify(second));
      assert.ok(cookies.get('/SecondPlayer')?.includes(savedCookie), 'Expected the original cookie in the next browser process');
    }
    const challenge = await fetch(base + '/v1/psnprofiles/profiles/Challenge', { headers });
    assert.equal(challenge.status, 503);
    assert.match((await challenge.json()).error.message, /browser verification/);
    const redirect = await fetch(base + '/v1/psnprofiles/profiles/Redirect', { headers });
    assert.equal(redirect.status, 503);
    const blocked = await fetch(base + '/v1/psnprofiles/profiles/Blocked', { headers });
    assert.equal(blocked.status, 503);
    assert.match((await blocked.json()).error.message, /HTTP 403/);
    const privateProfile = await fetch(base + '/v1/psnprofiles/profiles/PrivatePlayer', { headers });
    assert.equal(privateProfile.status, 403);
    assert.equal((await privateProfile.json()).error.code, 'PROFILE_PRIVATE');
    assert.deepEqual(requests, [
      '/ExamplePlayer', '/profile.js', '/profile-data', `/profiles/${steam.id}`,
      ...(expectPersistence ? ['/SecondPlayer'] : []), '/Challenge', '/Redirect', '/Blocked', '/PrivatePlayer',
    ]);
  } finally {
    await Promise.all([api, upstream].map(server => new Promise(resolve => server.close(resolve))));
  }
});
