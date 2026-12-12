import { LookupError } from './api.js';

function metric(labels, min = 0) {
  return { labels, min };
}

const fieldsBySource = {
  psnprofiles: {
    trophyLevel: metric(['level', 'trophy level'], 1),
    platinum: metric(['platinum', 'platinum trophies']),
    gold: metric(['gold', 'gold trophies']),
    silver: metric(['silver', 'silver trophies']),
    bronze: metric(['bronze', 'bronze trophies']),
    worldRank: metric(['world rank', 'world ranking', 'global rank'], 1),
    countryRank: metric(['country rank', 'country ranking', 'national rank'], 1),
  },
  steamhunters: {
    achievementCount: metric(['achievements', 'achievements unlocked', 'unlocked achievements']),
    completedGameCount: metric(['completed games', 'games completed', 'perfect games']),
    rank: metric(['rank', 'world rank', 'global rank', 'leaderboard rank'], 1),
  },
};

function parseInteger(text, min) {
  const value = text.trim().replace(/^#\s*/, '');
  if (!/^\d+$|^\d{1,3}(?:,\d{3})+$/.test(value)) return null;
  const number = Number(value.replaceAll(',', ''));
  return Number.isSafeInteger(number) && number >= min ? number : null;
}

export function extractProfile(profile, page) {
  const displayName = page.displayName?.trim();
  if (!displayName || displayName.length > 100 ||
      (profile.source === 'psnprofiles' && displayName.toLowerCase() !== profile.id.toLowerCase())) {
    throw new LookupError(503, 'SOURCE_UNAVAILABLE', 'The source profile identity could not be verified.');
  }

  const fields = fieldsBySource[profile.source];
  const rows = page.stats.map(({ label, value }) => ({ label: label.toLowerCase(), value }));
  const values = {};
  for (const [key, field] of Object.entries(fields)) {
    const matches = rows.filter(row => field.labels.includes(row.label));
    const observed = new Set(matches.map(row => parseInteger(row.value, field.min)));
    values[key] = observed.size === 1 ? [...observed][0] : null;
  }

  if (Object.values(values).every(value => value === null)) {
    throw new LookupError(503, 'SOURCE_UNAVAILABLE', 'The source did not return recognizable profile statistics.');
  }

  if (profile.source === 'psnprofiles') {
    return {
      onlineId: profile.id,
      displayName,
      trophyLevel: values.trophyLevel,
      trophyCounts: { platinum: values.platinum, gold: values.gold, silver: values.silver, bronze: values.bronze },
      ranks: { world: values.worldRank, country: values.countryRank, countryCode: page.countryCode ?? null },
      recentGames: null,
    };
  }
  return { steamId64: profile.id, displayName, ...values, recentGames: null };
}
