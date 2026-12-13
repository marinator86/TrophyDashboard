import { resolveProfile } from './api.js';
import { openVisibleProfile } from './open-tab.js';

const sources = [
  ['psnprofiles', 'PSNProfiles', 'ASSISTED_PSN_ONLINE_ID'],
  ['steamhunters', 'SteamHunters', 'ASSISTED_STEAM_ID64'],
];

export function createAssistedProfiles(env, refresh, openTab = openVisibleProfile) {
  const targets = sources.flatMap(([source, label, setting]) => {
    const id = env[setting]?.trim();
    if (!id) return [];
    try {
      return [{ label, profile: resolveProfile(env, source, id), status: 'Waiting for a profile request' }];
    } catch (error) {
      return [{ label, status: 'Check configuration', detail: `${setting}. ${error.message}` }];
    }
  });
  return {
    async importProfile(profile) {
      const target = targets.find(({ profile: configured }) =>
        configured?.source === profile.source && configured.id.toLowerCase() === profile.id.toLowerCase());
      const result = await refresh(profile);
      if (!target) return result;

      if (!result.error) {
        target.initialised = true;
        target.status = 'Imported';
        target.lastRead = result.fetchedAt;
        target.detail = undefined;
      } else if (result.error.code === 'PROFILE_TAB_REQUIRED') {
        if (!target.initialised) {
          try {
            await openTab(env.ASSISTED_CDP_HOST, target.profile.sourceUrl, env.ASSISTED_CDP_PORT);
            target.initialised = true;
          } catch {
            target.status = 'Chromium unavailable';
            target.detail = 'Check that the Chromium container is running and reachable.';
            return { error: { status: 503, code: 'ASSISTED_BROWSER_UNAVAILABLE', message: target.detail } };
          }
        }
        target.status = 'Open or verify the profile';
        target.detail = 'In Chromium, open the profile tab if it is closed. Complete any verification the site displays, then retry the request.';
      } else if (result.error.code === 'PROFILE_TAB_NOT_READY') {
        target.initialised = true;
        target.status = 'Waiting for the profile';
        target.detail = 'Complete any verification in Chromium, then retry the request.';
      } else {
        target.status = 'Import unavailable';
        target.detail = result.error.message;
        if (result.error.code === 'PROFILE_PRIVATE' || result.error.code === 'NOT_FOUND') target.lastRead = undefined;
      }
      return result;
    },
    status() {
      return targets.map(({ label, status, detail, lastRead }) => ({ label, status, detail, lastRead }));
    },
  };
}
