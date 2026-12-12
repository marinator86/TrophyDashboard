import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { assistedPage } from '../src/assisted-page.js';
import { createAssistedSync } from '../src/assisted-sync.js';

test('assisted sync opens the remote profile once and imports at intervals without reopening it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reads = [];
  const opens = [];
  const absent = { error: { code: 'PROFILE_TAB_REQUIRED' } };
  const waiting = { error: { code: 'PROFILE_TAB_NOT_READY' } };
  const snapshot = { fetchedAt: '2026-12-12T10:00:00Z' };
  const responses = [absent, waiting, snapshot, absent];
  const sync = createAssistedSync({
    ASSISTED_CDP_HOST: 'raspi.home.arpa',
    ASSISTED_CDP_PORT: '9322',
    ASSISTED_PSN_ONLINE_ID: 'ExamplePlayer',
    ASSISTED_SYNC_SECONDS: '1',
  }, async profile => {
    reads.push(profile);
    return responses.shift();
  }, async (...args) => { opens.push(args); });

  try {
    sync.start();
    await setImmediate();
    assert.deepEqual(opens, [['raspi.home.arpa', 'https://psnprofiles.com/ExamplePlayer', '9322']]);
    assert.equal(sync.status().targets[0].status, 'Open or verify the profile');

    t.mock.timers.tick(1000);
    await setImmediate();
    assert.equal(sync.status().targets[0].status, 'Waiting for the profile');

    t.mock.timers.tick(1000);
    await setImmediate();
    assert.equal(sync.status().targets[0].lastRead, snapshot.fetchedAt);
    assert.equal(sync.status().targets[0].status, 'Imported');

    t.mock.timers.tick(1000);
    await setImmediate();
    assert.equal(sync.status().targets[0].status, 'Open or verify the profile');
    assert.equal(sync.status().targets[0].lastRead, snapshot.fetchedAt);
    assert.equal(opens.length, 1);
    assert.equal(reads.length, 4);
    assert.ok(reads.every(profile => profile.sourceUrl === 'https://psnprofiles.com/ExamplePlayer'));
  } finally {
    await sync.stop();
  }
  t.mock.timers.tick(1000);
  assert.equal(reads.length, 4);
});

test('the status page links to the remote viewer and prompts for verification', async () => {
  const response = assistedPage({ seconds: 60, targets: [{ label: 'PSNProfiles', status: 'Waiting for the profile' }] },
    'https://raspi.home.arpa:5800/');
  const html = await response.text();
  assert.match(html, /href="https:\/\/raspi\.home\.arpa:5800\/"/);
  assert.match(html, /Complete any verification in Chromium/);
  assert.match(html, /reads the open pages every 60 seconds/);
  assert.match(html, /Waiting for the profile/);
});
