import { resolveProfile } from './api.js';
import { openVisibleProfile } from './open-tab.js';

const sources = [
  ['psnprofiles', 'PSNProfiles', 'ASSISTED_PSN_ONLINE_ID'],
  ['steamhunters', 'SteamHunters', 'ASSISTED_STEAM_ID64'],
];

export function createAssistedSync(env, importProfile, openTab = openVisibleProfile) {
  if (!env.ASSISTED_CDP_HOST) return;
  const requestedInterval = Number(env.ASSISTED_SYNC_SECONDS || 60);
  const seconds = Number.isSafeInteger(requestedInterval) && requestedInterval > 0 && requestedInterval <= 2147483
    ? requestedInterval : 60;
  const targets = sources.flatMap(([source, label, setting]) => {
    const id = env[setting]?.trim();
    if (!id) return [];
    try {
      return [{ label, profile: resolveProfile(env, source, id), status: 'Waiting for Chromium' }];
    } catch (error) {
      return [{ label, status: 'Check configuration', detail: `${setting}. ${error.message}` }];
    }
  });
  let running;
  let timer;
  let stopped = false;

  async function checkProfiles() {
    for (const target of targets) {
      if (stopped) break;
      if (!target.profile) continue;
      try {
        const result = await importProfile(target.profile);
        if (stopped) break;
        if (!result.error) {
          target.initialised = true;
          target.status = 'Imported';
          target.lastRead = result.fetchedAt;
          target.detail = 'The latest snapshot is available through the profile API.';
          continue;
        }
        const { code, message } = result.error;
        if (code === 'PROFILE_TAB_REQUIRED') {
          if (!target.initialised) {
            await openTab(env.ASSISTED_CDP_HOST, target.profile.sourceUrl, env.ASSISTED_CDP_PORT);
            target.initialised = true;
          }
          target.status = 'Open or verify the profile';
          target.detail = 'In Chromium, open the profile tab if it is closed. Complete any verification the site displays.';
        } else if (code === 'PROFILE_TAB_NOT_READY') {
          target.initialised = true;
          target.status = 'Waiting for the profile';
          target.detail = 'Complete any verification in Chromium and leave the profile tab open.';
        } else {
          target.status = code === 'LOOKUP_BUSY' ? 'Waiting for the next check' : 'Import unavailable';
          target.detail = message;
        }
      } catch {
        target.status = 'Chromium unavailable';
        target.detail = 'Check that the Chromium container is running and reachable.';
      }
    }
  }

  function start() {
    if (stopped || running || !targets.some(target => target.profile)) return;
    running = checkProfiles().finally(() => {
      running = undefined;
      if (!stopped) timer = setTimeout(start, seconds * 1000).unref();
    });
  }

  return {
    start,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
    status() {
      return { seconds, targets: targets.map(({ label, status, detail, lastRead }) => ({ label, status, detail, lastRead })) };
    },
  };
}
