import { DatabaseSync } from 'node:sqlite';
import { LookupError } from './api.js';
import { readBrowserProfile } from './browser.js';
import { mapProfileLabels } from './openrouter.js';
import { readOpenProfile } from './open-tab.js';
import { extractProfile } from './profile.js';

const cacheDuration = 6 * 60 * 60 * 1000;
const dailyLimit = 40;

export function createLookups(env, readPage = readBrowserProfile, readTab = readOpenProfile) {
  const db = new DatabaseSync(env.PROFILE_DB_PATH || 'profile-api.sqlite');
  db.exec(`
    CREATE TABLE IF NOT EXISTS snapshots (key TEXT PRIMARY KEY, expires INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS quotas (kind TEXT PRIMARY KEY, day TEXT NOT NULL, count INTEGER NOT NULL);
  `);
  const removeExpired = db.prepare('DELETE FROM snapshots WHERE expires <= ?');
  const find = db.prepare('SELECT payload FROM snapshots WHERE key = ? AND expires > ?');
  const save = db.prepare('INSERT OR REPLACE INTO snapshots VALUES (?, ?, ?)');
  const reserve = db.prepare(`
    INSERT INTO quotas VALUES (?, ?, 1)
    ON CONFLICT(kind) DO UPDATE SET
      day = excluded.day,
      count = CASE WHEN quotas.day = excluded.day THEN quotas.count + 1 ELSE 1 END
    WHERE quotas.day <> excluded.day OR quotas.count < ?
  `);
  const expire = () => removeExpired.run(Date.now());
  expire();
  const cleanup = setInterval(expire, 60_000).unref();
  const browserPort = Number(env.CHROMIUM_CDP_PORT || 9222);
  const browserHosts = {
    psnprofiles: env.CHROMIUM_CDP_HOST,
    steamhunters: env.STEAMHUNTERS_CDP_HOST || env.CHROMIUM_CDP_HOST,
  };
  let active;

  function reserveToday(kind) {
    return reserve.run(kind, new Date().toISOString().slice(0, 10), dailyLimit).changes > 0;
  }

  async function refresh(key, profile) {
    try {
      const host = browserHosts[profile.source];
      const endpoint = host ? { host, port: browserPort } : undefined;
      const page = profile.openTab
        ? await readTab(env.ASSISTED_CDP_HOST, profile, env.ASSISTED_CDP_PORT)
        : await readPage(env.CHROMIUM_PATH || 'chromium', profile, endpoint);
      const fetchedAt = Date.now();
      const modelEnabled = env.OPENROUTER_API_KEY && env.ENABLE_OPENROUTER === 'true';
      const mapLabels = modelEnabled ? (fields, labels) => {
        if (!reserveToday('model')) return null;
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
        return { error: { status: error.status, code: error.code, message: error.message } };
      }
      return { error: { status: 503, code: 'SOURCE_UNAVAILABLE', message: 'The profile could not be read.' } };
    } finally {
      active = undefined;
    }
  }

  return {
    async lookup(profile) {
      const key = `${profile.source}:${profile.id.toLowerCase()}`;
      if (profile.openTab && !env.ASSISTED_CDP_HOST) {
        return { error: { status: 503, code: 'ASSISTED_BROWSER_UNAVAILABLE', message: 'The visible browser is unavailable.' } };
      }
      const cached = find.get(key, Date.now());
      if (cached && !profile.openTab) return JSON.parse(cached.payload);
      const lookupKey = profile.openTab ? `open-tab:${key}` : key;
      if (active?.key === lookupKey) return active.pending;
      if (active) {
        return { error: { status: 503, code: 'LOOKUP_BUSY', message: 'A browser refresh is in progress.', retryAfter: 2 } };
      }
      if (!profile.openTab && !reserveToday('browser')) {
        return { error: { status: 503, code: 'BROWSER_QUOTA', message: 'The daily browser allowance has been reached.' } };
      }
      // Start on the next microtask so active is set even if readPage throws synchronously.
      const pending = Promise.resolve().then(() => refresh(key, profile));
      active = { key: lookupKey, pending };
      return pending;
    },
    close() {
      clearInterval(cleanup);
      db.close();
    },
  };
}
