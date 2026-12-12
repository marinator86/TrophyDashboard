import { once } from 'node:events';
import { LookupError } from './api.js';
import { withChromium, withRemoteChromium } from './cdp.js';

// This function runs inside the rendered page. Return only bounded profile evidence.
export function readProfileDocument({ source, id }) {
  const clean = text => (text ?? '').replace(/\s+/g, ' ').trim();
  const headings = [...document.querySelectorAll('h1, h2, [role="alert"], .alert, .notice')].slice(0, 12);
  const notice = [document.title, ...headings.map(node => node.innerText)].map(clean).join('\n');
  const privateProfile = /\b(?:this\s+(?:user(?:'s)?\s+)?(?:profile|account)\s+is\s+(?:probably\s+)?private|profile\s+is\s+set\s+to\s+private|private\s+profile)\b/i.test(notice);
  const missingProfile = /\b(?:profile|user|player)\s+not\s+found\b/i.test(notice);
  const headingsByPriority = [...document.querySelectorAll('.profile-username, .profile-header .username, .profile-bar .username'), ...document.querySelectorAll('h1')];
  const siteTitle = document.title.replace(/(?:['’]s\s+PSN\s+Profile|[-|·]\s*(?:PSNProfiles|Steam Hunters)).*$/i, '');
  const names = [...headingsByPriority.slice(0, 12).map(node => clean(node.innerText)), clean(siteTitle)];
  const displayName = source === 'psnprofiles'
    ? names.find(name => name.toLowerCase() === id.toLowerCase())
    : names.find(name => name && !/^steam hunters$/i.test(name));

  const stats = [];
  const seen = new Set();
  const addPair = (first, second) => {
    if (stats.length >= 40) return;
    let label = clean(first).replace(/:$/, '');
    let value = clean(second);
    const number = /^#?\s*\d[\d,]*$/;
    if (number.test(label)) [label, value] = [value, label];
    if (!/^[a-z][a-z\s]{1,39}$/i.test(label) || value.length > 20 || !number.test(value)) return;
    const key = `${label.toLowerCase()}:${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    stats.push({ label, value });
  };

  let countryCode = null;
  if (source === 'psnprofiles') {
    const bar = document.querySelector('.profile-bar');
    addPair('Trophy level', bar?.querySelector('.level-box span')?.innerText);
    for (const tier of ['platinum', 'gold', 'silver', 'bronze']) {
      addPair(tier, bar?.querySelector(`li.${tier}`)?.innerText);
    }
    const country = [...(bar?.querySelector('#bar-country')?.classList ?? [])].find(name => /^[a-z]{2}$/i.test(name));
    countryCode = country?.toUpperCase() ?? null;
    for (const anchor of document.querySelectorAll('a[href^="/leaderboard/all"]')) {
      if (new URL(anchor.href).searchParams.get('h')?.toLowerCase() !== id.toLowerCase()) continue;
      const label = clean(anchor.querySelector('span')?.innerText);
      if (/^(world|country) rank$/i.test(label)) {
        const value = [...anchor.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('');
        addPair(label, value);
      }
    }
  } else {
    for (const stat of document.querySelectorAll('.banner .list-stats > li')) {
      if (!stat.getClientRects().length) continue;
      const lines = stat.innerText.split('\n').map(clean).filter(Boolean);
      if (lines.length === 2) addPair(...lines);
    }
    const pointsRank = document.querySelector('.banner [title="Global points rank"]');
    if (pointsRank) addPair('Global rank', pointsRank.innerText);
  }

  const profileSections = document.querySelectorAll('.profile-bar, #profile-bar, .profile-header, #profile-header, .profile-stats, #profile-stats');
  const sections = profileSections.length ? profileSections : [document.querySelector('main, #content') ?? document.body];
  for (const section of [...sections].slice(0, 6)) {
    for (const node of [...section.querySelectorAll('dt, tr, li, .stat, .statistic, .list-group-item, [class*="stat-"]')].slice(0, 100)) {
      if (node.closest('[hidden], [aria-hidden="true"]')) continue;
      if (node.tagName === 'DT' && node.nextElementSibling?.tagName === 'DD') {
        addPair(node.innerText, node.nextElementSibling.innerText);
      }
      if (node.children.length === 2) addPair(node.children[0].innerText, node.children[1].innerText);
      const lines = (node.innerText ?? '').split('\n').map(clean).filter(Boolean);
      if (lines.length === 2) addPair(...lines);
      const titledIcon = node.querySelector('[title], [aria-label]');
      if (titledIcon) addPair(titledIcon.getAttribute('title') ?? titledIcon.getAttribute('aria-label'), node.innerText);
    }
  }
  return { displayName: displayName?.slice(0, 101), stats, privateProfile, missingProfile, countryCode };
}

function isVerificationResponse({ responseHeaders }) {
  return responseHeaders?.some(({ name, value }) => name.toLowerCase() === 'cf-mitigated' && value === 'challenge');
}

function upstreamError({ responseStatusCode: status, responseHeaders, responseErrorReason }) {
  if (responseErrorReason) return new LookupError(503, 'SOURCE_UNAVAILABLE', 'The profile request failed.');
  if (isVerificationResponse({ responseHeaders })) {
    return new LookupError(503, 'SOURCE_UNAVAILABLE', 'The source requires a browser verification check.');
  }
  const headers = new Map((responseHeaders ?? []).map(({ name, value }) => [name.toLowerCase(), value]));
  if (status === 404) return new LookupError(404, 'NOT_FOUND', 'Profile not found.');
  if (status < 200 || status >= 300) {
    return new LookupError(503, 'SOURCE_UNAVAILABLE', `The source returned HTTP ${status}.`);
  }
  if (Number(headers.get('content-length')) > 2_000_000 ||
      !headers.get('content-type')?.toLowerCase().startsWith('text/html')) {
    return new LookupError(503, 'SOURCE_UNAVAILABLE', 'The source did not return an accessible profile.');
  }
}

const profileResources = new Set(['Script', 'Stylesheet', 'Image', 'Font', 'XHR', 'Fetch']);
const renderPolicy = [
  'sandbox allow-scripts allow-same-origin', "default-src 'self'", "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'", "frame-src 'none'", "worker-src 'none'", "object-src 'none'",
  "form-action 'none'", "base-uri 'none'",
].join('; ');

export function readBrowserProfile(executable, profile, endpoint) {
  const target = new URL(profile.sourceUrl);
  async function visit(client) {
    const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => client.send(method, params, sessionId);
    const readyLoaders = new Set();
    client.on('Page.lifecycleEvent', (event, session) => {
      if (session === sessionId && event.name === 'DOMContentLoaded') {
        readyLoaders.add(event.loaderId);
        client.emit('documentReady');
      }
    });

    let documentRequested = false;
    let documentAccepted = false;
    let refused;
    client.on('Fetch.requestPaused', (event, session) => {
      if (session !== sessionId) return;
      const { requestId, request, resourceType } = event;
      const readOnly = request.method === 'GET';
      const documentRequest = readOnly && request.url === target.href && resourceType === 'Document';
      const responseStage = event.responseStatusCode !== undefined || event.responseErrorReason;
      const resource = readOnly && documentAccepted && profileResources.has(resourceType) &&
        new URL(request.url).origin === target.origin;

      async function resume() {
        if (documentRequest && !responseStage && !documentRequested) {
          documentRequested = true;
          return send('Fetch.continueRequest', { requestId });
        }
        if (documentRequest && responseStage && !documentAccepted) {
          refused = upstreamError(event);
          if (!refused) {
            documentAccepted = true;
            return send('Fetch.continueResponse', {
              requestId,
              responseCode: event.responseStatusCode,
              responsePhrase: event.responseStatusText,
              responseHeaders: [...event.responseHeaders, { name: 'Content-Security-Policy', value: renderPolicy }],
            });
          }
        }
        if (resource && (!responseStage || (!event.responseErrorReason && event.responseStatusCode < 300 &&
            !isVerificationResponse(event)))) {
          return send('Fetch.continueRequest', { requestId });
        }
        return send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      }
      resume().catch(error => client.fail(error));
    });

    await client.send('Browser.setDownloadBehavior', { behavior: 'deny' });
    await send('Network.setBypassServiceWorker', { bypass: true });
    await send('Page.enable');
    await send('Page.setLifecycleEventsEnabled', { enabled: true });
    await send('Fetch.enable', { patterns: [{ requestStage: 'Request' }, { requestStage: 'Response' }] });
    const navigation = await send('Page.navigate', { url: target.href });
    if (refused) throw refused;
    if (navigation.errorText || !navigation.loaderId) {
      throw new LookupError(503, 'SOURCE_UNAVAILABLE', 'The profile page could not be opened.');
    }
    while (!readyLoaders.has(navigation.loaderId)) {
      await once(client, 'documentReady', { signal: client.signal });
    }

    const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: navigation.frameId });
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      contextId: executionContextId,
      expression: `(async () => {
        const read = ${readProfileDocument.toString()};
        const profile = ${JSON.stringify({ source: profile.source, id: profile.id })};
        const deadline = performance.now() + 2000;
        let evidence = read(profile);
        while (!evidence.privateProfile && !evidence.missingProfile &&
               (!evidence.displayName || !evidence.stats.length) && performance.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 100));
          evidence = read(profile);
        }
        return evidence;
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const evidence = result?.value;
    if (exceptionDetails || !evidence) throw new Error('Chromium could not read the profile document.');
    if (evidence.privateProfile) throw new LookupError(403, 'PROFILE_PRIVATE', 'The source reports a private profile.');
    if (evidence.missingProfile) throw new LookupError(404, 'NOT_FOUND', 'Profile not found.');
    return evidence;
  }
  return endpoint ? withRemoteChromium(endpoint, visit) : withChromium(executable, visit);
}
