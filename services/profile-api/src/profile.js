import { LookupError } from './api.js';

function metric(labels, evidence, min = 0, max = Number.MAX_SAFE_INTEGER) {
  return { labels, evidence, min, max };
}

const fieldsBySource = {
  psnprofiles: {
    trophyLevel: metric(['level', 'trophy level'], /\blevel\b/, 1),
    platinum: metric(['platinum', 'platinum trophies'], /\bplatinum\b/),
    gold: metric(['gold', 'gold trophies'], /\bgold\b/),
    silver: metric(['silver', 'silver trophies'], /\bsilver\b/),
    bronze: metric(['bronze', 'bronze trophies'], /\bbronze\b/),
    worldRank: metric(['world rank', 'world ranking', 'global rank'], /^(?=.*\b(world|worldwide|global)\b)(?=.*\b(rank|ranking|standing|position|place)\b)/, 1),
    countryRank: metric(['country rank', 'country ranking', 'national rank'], /^(?=.*\b(country|national)\b)(?=.*\b(rank|ranking|standing|position|place)\b)/, 1),
  },
  steamhunters: {
    achievementCount: metric(['achievements', 'achievements unlocked', 'unlocked achievements'], /^(?!.*\b(rank|ranking|standing|position|place)\b).*\bachievements?\b/),
    completedGameCount: metric(['completed games', 'games completed', 'perfect games'], /(?=.*\b(completed|perfect)\b).*\bgames?\b/),
    rank: metric(['rank', 'world rank', 'global rank', 'leaderboard rank'], /\b(rank|ranking|standing|position|place)\b/, 1),
  },
};

// Only interface vocabulary is eligible for sending to the model. Values stay in the Worker.
const interfaceWords = new Set([
  'achievement', 'achievements', 'bronze', 'completed', 'count', 'country', 'earned', 'game',
  'games', 'global', 'gold', 'leaderboard', 'level', 'national', 'number', 'of', 'perfect',
  'place', 'platinum', 'position', 'rank', 'ranking', 'silver', 'standing', 'total', 'trophies',
  'trophy', 'unlocked', 'world', 'worldwide',
]);

function parseInteger(text, field) {
  const value = text.trim().replace(/^#\s*/, '');
  if (!/^\d+$|^\d{1,3}(?:,\d{3})+$/.test(value)) return null;
  const number = Number(value.replaceAll(',', ''));
  return Number.isSafeInteger(number) && number >= field.min && number <= field.max ? number : null;
}

export async function extractProfile(profile, page, mapLabels) {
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
    const observed = new Set(matches.map(row => parseInteger(row.value, field)));
    values[key] = observed.size === 1 ? [...observed][0] : null;
  }

  if (mapLabels) {
    const knownLabels = new Set(Object.values(fields).flatMap(field => field.labels));
    const missing = Object.keys(fields).filter(key => values[key] === null);
    const candidates = rows.filter(row => !knownLabels.has(row.label) &&
      row.label.split(' ').every(word => interfaceWords.has(word)) &&
      missing.some(key => fields[key].evidence.test(row.label) && parseInteger(row.value, fields[key]) !== null));
    if (candidates.length) {
      const labels = candidates.map(({ label }, index) => ({ index, label }));
      const mapping = await mapLabels(missing, labels);
      for (const key of missing) {
        const index = mapping?.[key];
        const row = Number.isInteger(index) ? candidates[index] : undefined;
        if (row && fields[key].evidence.test(row.label)) {
          const observed = new Set(candidates.filter(candidate => candidate.label === row.label)
            .map(candidate => parseInteger(candidate.value, fields[key])));
          if (observed.size === 1) values[key] = [...observed][0];
        }
      }
    }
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
