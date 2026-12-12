import { lookup } from 'node:dns/promises';
import { LookupError } from './api.js';
import { readProfileDocument } from './browser.js';
import { withWebSocketCDP } from './cdp.js';

export async function visibleBrowserEndpoint(host, port = 9222) {
  const endpointPort = Number(port);
  if (!Number.isInteger(endpointPort) || endpointPort < 1 || endpointPort > 65535) {
    throw new Error('Invalid assisted browser CDP port.');
  }
  // Chromium accepts numeric addresses for its private discovery endpoint.
  const { address } = await lookup(host, { family: 4 });
  return `http://${address}:${endpointPort}`;
}

export async function openVisibleProfile(host, sourceUrl, port) {
  const endpoint = await visibleBrowserEndpoint(host, port);
  const response = await fetch(`${endpoint}/json/version`, { redirect: 'error', signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error('The visible browser is unavailable.');
  const { webSocketDebuggerUrl } = await response.json();
  const path = new URL(webSocketDebuggerUrl).pathname;
  if (!/^\/devtools\/browser\/[a-f0-9-]+$/i.test(path)) throw new Error('Invalid Chromium browser endpoint.');
  await withWebSocketCDP(`${endpoint.replace(/^http:/, 'ws:')}${path}`, client =>
    client.send('Target.createTarget', { url: sourceUrl }));
}

export async function readOpenProfile(host, profile, port) {
  const target = new URL(profile.sourceUrl);
  const path = target.pathname.replace(/\/$/, '');
  const endpoint = await visibleBrowserEndpoint(host, port);
  const discovery = await fetch(`${endpoint}/json/list`, { redirect: 'error', signal: AbortSignal.timeout(3000) });
  if (!discovery.ok) throw new LookupError(503, 'ASSISTED_BROWSER_UNAVAILABLE', 'The visible browser is unavailable.');
  const tabs = await discovery.json();
  const steamProfilePath = /^\/(?:id\/[A-Za-z0-9_-]+|profiles\/[0-9]{17})(?:\/games)?\/?$/;
  const candidates = tabs.filter(item => {
    if (item.type !== 'page' || !/^[a-f0-9]+$/i.test(item.id) || !URL.canParse(item.url)) return false;
    const url = new URL(item.url);
    return url.origin === target.origin && (url.pathname.replace(/\/$/, '') === path ||
      (profile.source === 'steamhunters' && steamProfilePath.test(url.pathname)));
  });
  let matched = false;
  for (const tab of candidates) {
    const socketUrl = `${endpoint.replace(/^http:/, 'ws:')}/devtools/page/${tab.id}`;
    const evidence = await withWebSocketCDP(socketUrl, async client => {
      const { frameTree } = await client.send('Page.getFrameTree');
      const { executionContextId } = await client.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id });
      const { result } = await client.send('Runtime.evaluate', {
        contextId: executionContextId,
        expression: `(() => {
          if (location.origin !== ${JSON.stringify(target.origin)}) return null;
          const exact = location.pathname.replace(/\\/$/, '') === ${JSON.stringify(path)};
          const steamId = document.documentElement.dataset.steamid;
          const steamProfile = ${profile.source === 'steamhunters'} && ${steamProfilePath}.test(location.pathname);
          if (steamProfile && steamId && steamId !== ${JSON.stringify(profile.id)}) return null;
          if (!exact && !(steamProfile && steamId === ${JSON.stringify(profile.id)})) return null;
          return (${readProfileDocument.toString()})(${JSON.stringify({ source: profile.source, id: profile.id })});
        })()`,
        returnByValue: true,
      });
      return result?.value;
    });
    if (!evidence) continue;
    matched = true;
    if (evidence.privateProfile) throw new LookupError(403, 'PROFILE_PRIVATE', 'The source reports a private profile.');
    if (evidence.missingProfile) throw new LookupError(404, 'NOT_FOUND', 'Profile not found.');
    if (evidence.displayName && evidence.stats.length) return evidence;
  }
  if (!matched) {
    throw new LookupError(409, 'PROFILE_TAB_REQUIRED', 'Open the requested profile in the visible browser.');
  }
  throw new LookupError(409, 'PROFILE_TAB_NOT_READY', 'Wait until the visible browser shows the profile, then import it.');
}
