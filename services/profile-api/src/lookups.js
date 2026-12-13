import { DatabaseSync } from 'node:sqlite';
import { LookupError } from './api.js';
import { createAssistedProfiles } from './assisted-profiles.js';
import { readOpenProfile } from './open-tab.js';
import { extractProfile } from './profile.js';

const sixHours = 6 * 60 * 60 * 1000;
const profileKey = ({ source, id }) => `${source}:${id.toLowerCase()}`;

export function createLookups(env, readTab = readOpenProfile, openTab) {
  const requestedAge = Number(env.PROFILE_CACHE_SECONDS || env.ASSISTED_SYNC_SECONDS || 60);
  const seconds = Number.isSafeInteger(requestedAge) && requestedAge > 0 && requestedAge <= 2147483
    ? requestedAge : 60;
  const freshFor = seconds * 1000;
  const retainFor = Math.max(sixHours, freshFor);
  const db = new DatabaseSync(env.PROFILE_DB_PATH || 'profile-api.sqlite');
  db.exec(`
    CREATE TABLE IF NOT EXISTS snapshots (key TEXT PRIMARY KEY, expires INTEGER NOT NULL, payload TEXT NOT NULL);
  `);
  const removeExpired = db.prepare('DELETE FROM snapshots WHERE expires <= ?');
  const find = db.prepare('SELECT expires, payload FROM snapshots WHERE key = ? AND expires > ?');
  const save = db.prepare('INSERT OR REPLACE INTO snapshots VALUES (?, ?, ?)');
  const remove = db.prepare('DELETE FROM snapshots WHERE key = ?');
  const assisted = createAssistedProfiles(env, refresh, openTab);
  let active;

  async function refresh(profile) {
    const key = profileKey(profile);
    try {
      const page = await readTab(env.ASSISTED_CDP_HOST, profile, env.ASSISTED_CDP_PORT);
      const fetchedAt = Date.now();
      const data = extractProfile(profile, page);
      const snapshot = {
        source: profile.source,
        sourceUrl: profile.sourceUrl,
        fetchedAt: new Date(fetchedAt).toISOString(),
        freshness: 'fresh',
        data,
      };
      save.run(key, fetchedAt + retainFor, JSON.stringify(snapshot));
      return snapshot;
    } catch (error) {
      if (error instanceof LookupError) {
        if (error.code === 'PROFILE_PRIVATE' || error.code === 'NOT_FOUND') remove.run(key);
        return { error: { status: error.status, code: error.code, message: error.message } };
      }
      return { error: { status: 503, code: 'SOURCE_UNAVAILABLE', message: 'The profile could not be read.' } };
    }
  }

  function importProfile(key, profile) {
    if (!env.ASSISTED_CDP_HOST) {
      return { error: { status: 503, code: 'ASSISTED_BROWSER_UNAVAILABLE', message: 'The visible browser is unavailable.' } };
    }
    if (active?.key === key) return active.pending;
    if (active) {
      return { error: { status: 503, code: 'LOOKUP_BUSY', message: 'A profile import is in progress.', retryAfter: 2 } };
    }
    const pending = assisted.importProfile(profile).finally(() => { active = undefined; });
    active = { key, pending };
    return pending;
  }

  return {
    async lookup(profile) {
      const key = profileKey(profile);
      const now = Date.now();
      const row = find.get(key, now);
      const cached = row && JSON.parse(row.payload);
      if (cached && now - Date.parse(cached.fetchedAt) < freshFor) return cached;

      removeExpired.run(now);
      const result = await importProfile(key, profile);
      if (row?.expires > Date.now() && result.error &&
          result.error.code !== 'PROFILE_PRIVATE' && result.error.code !== 'NOT_FOUND') {
        return { ...cached, freshness: 'stale' };
      }
      return result;
    },
    status() {
      return { seconds, targets: assisted.status() };
    },
    async close() {
      await active?.pending;
      db.close();
    },
  };
}
