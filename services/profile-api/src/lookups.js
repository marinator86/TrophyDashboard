import { DatabaseSync } from 'node:sqlite';
import { LookupError } from './api.js';
import { mapProfileLabels } from './openrouter.js';
import { readOpenProfile } from './open-tab.js';
import { extractProfile } from './profile.js';

const cacheDuration = 6 * 60 * 60 * 1000;
const dailyModelLimit = 40;
const profileKey = ({ source, id }) => `${source}:${id.toLowerCase()}`;

export function createLookups(env, readTab = readOpenProfile) {
  const db = new DatabaseSync(env.PROFILE_DB_PATH || 'profile-api.sqlite');
  db.exec(`
    CREATE TABLE IF NOT EXISTS snapshots (key TEXT PRIMARY KEY, expires INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS quotas (kind TEXT PRIMARY KEY, day TEXT NOT NULL, count INTEGER NOT NULL);
  `);
  const removeExpired = db.prepare('DELETE FROM snapshots WHERE expires <= ?');
  const find = db.prepare('SELECT payload FROM snapshots WHERE key = ? AND expires > ?');
  const save = db.prepare('INSERT OR REPLACE INTO snapshots VALUES (?, ?, ?)');
  const remove = db.prepare('DELETE FROM snapshots WHERE key = ?');
  const reserve = db.prepare(`
    INSERT INTO quotas VALUES ('model', ?, 1)
    ON CONFLICT(kind) DO UPDATE SET
      day = excluded.day,
      count = CASE WHEN quotas.day = excluded.day THEN quotas.count + 1 ELSE 1 END
    WHERE quotas.day <> excluded.day OR quotas.count < ?
  `);
  const expire = () => removeExpired.run(Date.now());
  expire();
  const cleanup = setInterval(expire, 60_000).unref();
  let active;

  async function refresh(key, profile) {
    try {
      const page = await readTab(env.ASSISTED_CDP_HOST, profile, env.ASSISTED_CDP_PORT);
      const fetchedAt = Date.now();
      const modelEnabled = env.OPENROUTER_API_KEY && env.ENABLE_OPENROUTER === 'true';
      const mapLabels = modelEnabled ? (fields, labels) => {
        if (!reserve.run(new Date().toISOString().slice(0, 10), dailyModelLimit).changes) return null;
        return mapProfileLabels(env.OPENROUTER_API_KEY, fields, labels);
      } : undefined;
      const data = await extractProfile(profile, page, mapLabels);
      const snapshot = {
        source: profile.source,
        sourceUrl: profile.sourceUrl,
        fetchedAt: new Date(fetchedAt).toISOString(),
        freshness: 'fresh',
        data,
      };
      save.run(key, fetchedAt + cacheDuration, JSON.stringify(snapshot));
      return snapshot;
    } catch (error) {
      if (error instanceof LookupError) {
        if (error.code === 'PROFILE_PRIVATE' || error.code === 'NOT_FOUND') remove.run(key);
        return { error: { status: error.status, code: error.code, message: error.message } };
      }
      return { error: { status: 503, code: 'SOURCE_UNAVAILABLE', message: 'The profile could not be read.' } };
    } finally {
      active = undefined;
    }
  }

  return {
    lookup(profile) {
      const cached = find.get(profileKey(profile), Date.now());
      if (cached) return JSON.parse(cached.payload);
      return { error: { status: 503, code: 'PROFILE_NOT_IMPORTED', message: 'No current snapshot is available. Import the profile from the visible browser.' } };
    },
    async importProfile(profile) {
      if (!env.ASSISTED_CDP_HOST) {
        return { error: { status: 503, code: 'ASSISTED_BROWSER_UNAVAILABLE', message: 'The visible browser is unavailable.' } };
      }
      const key = profileKey(profile);
      if (active?.key === key) return active.pending;
      if (active) {
        return { error: { status: 503, code: 'LOOKUP_BUSY', message: 'A browser refresh is in progress.', retryAfter: 2 } };
      }
      // Start on the next microtask so active is set even if readTab throws synchronously.
      const pending = Promise.resolve().then(() => refresh(key, profile));
      active = { key, pending };
      return pending;
    },
    close() {
      clearInterval(cleanup);
      db.close();
    },
  };
}
