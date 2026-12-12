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
