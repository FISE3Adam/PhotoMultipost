// JEU DE TEST : publications inventées, utilisées seulement par les tests. Le
// service ne charge jamais ce fichier (exclu de l'image par .dockerignore).
export const NOW = Date.parse('2026-12-23T10:30:00Z'); // mercredi, 11 h 30 à Paris
const DAY = 86_400_000;

export const post = (id, publishedAt, metrics = {}, format = 'image') => ({
  id: String(id),
  publishedAt: typeof publishedAt === 'string' ? Date.parse(publishedAt) : publishedAt,
  format,
  views: 100,
  likes: 5,
  comments: 0,
  saves: 0,
  shares: 0,
  clicks: null,
  ...metrics,
});

// `count` publications, une toutes les 60 heures, meilleures aux heures voulues
export const history = (count, isGood, { until = NOW - 3 * DAY, format } = {}) =>
  Array.from({ length: count }, (_, i) => {
    const at = until - i * 60 * 3_600_000;
    const good = isGood(new Date(at));
    return post(`p${i}`, at, good ? { views: 400, likes: 60 } : {}, format);
  });

export const config = {
  defaultTz: 'Europe/Paris',
  targets: [{ tz: 'America/New_York', weight: 0 }],
  priorPosts: 15,
  syncIntervalMs: 6 * 3_600_000,
  refreshCooldownMs: 15 * 60_000,
};

export const channel = (id, network, extra = {}) => ({
  id,
  name: `${network} (test)`,
  network,
  accountId: '1',
  organizationId: 'org',
  token: 'test-token',
  expired: false,
  disabled: false,
  refreshNeeded: false,
  scopes: null,
  ...extra,
});
