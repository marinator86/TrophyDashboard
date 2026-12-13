import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { assistedPage } from '../src/assisted-page.js';
import { LookupError } from '../src/api.js';
import { createLookups } from '../src/lookups.js';
import { createProfileServer } from '../src/server.js';

test('only an authenticated profile request starts an import or opens a configured tab', async () => {
  const env = {
    ASSISTED_CDP_HOST: 'raspi.home.arpa',
    ASSISTED_CDP_PORT: '9322',
    ASSISTED_PSN_ONLINE_ID: 'ExamplePlayer',
    ASSISTED_SYNC_SECONDS: '15',
    PROFILE_API_TOKEN: 'test-token',
    PROFILE_DB_PATH: ':memory:',
  };
  const reads = [];
  const opens = [];
  const responses = [
    new LookupError(409, 'PROFILE_TAB_REQUIRED', 'The tab is missing.'),
    new LookupError(409, 'PROFILE_TAB_NOT_READY', 'The page is not ready.'),
    { displayName: 'ExamplePlayer', stats: [{ label: 'Level', value: '221' }] },
  ];
  const lookups = createLookups(env, async (host, profile) => {
    reads.push(profile.sourceUrl);
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  }, async (...args) => { opens.push(args); });
  const server = createProfileServer(env, lookups);
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const root = `http://127.0.0.1:${server.address().port}`;
    const profileUrl = root + '/v1/psnprofiles/profiles/ExamplePlayer';
    const getProfile = () => fetch(profileUrl, { headers: { authorization: 'Bearer test-token' } });
    const before = await (await fetch(root)).text();
    assert.match(before, /Waiting for a profile request/);
    assert.match(before, /at least 15 seconds old/);
    assert.equal((await fetch(root + '/healthz')).status, 200);
    assert.equal((await fetch(profileUrl)).status, 401);
    assert.equal(reads.length, 0);
    assert.equal(opens.length, 0);

    assert.equal((await getProfile()).status, 409);
    assert.deepEqual(opens, [['raspi.home.arpa', 'https://psnprofiles.com/ExamplePlayer', '9322']]);
    assert.match(await (await fetch(root)).text(), /Open or verify the profile/);
    assert.equal((await getProfile()).status, 409);
    assert.match(await (await fetch(root)).text(), /Waiting for the profile/);
    const imported = await getProfile();
    assert.equal(imported.status, 200);
    assert.equal((await imported.json()).data.trophyLevel, 221);
    assert.match(await (await fetch(root)).text(), /Last import/);
    assert.equal(reads.length, 3);
    assert.equal(opens.length, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('the status page links to the remote viewer and prompts for verification', async () => {
  const response = assistedPage({ seconds: 60, targets: [{ label: 'PSNProfiles', status: 'Waiting for the profile' }] },
    'https://raspi.home.arpa:5800/');
  const html = await response.text();
  assert.match(html, /href="https:\/\/raspi\.home\.arpa:5800\/"/);
  assert.match(html, /Complete any verification in Chromium/);
  assert.match(html, /An API request reads the tab/);
  assert.match(html, /Waiting for the profile/);
});
