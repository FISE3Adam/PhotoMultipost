// Réponses de l'API, calculées à la demande depuis l'historique local (quelques
// millisecondes) : le score suit l'heure sans aucun appel aux réseaux.
import { calendarOf } from './calendar.mjs';
import { heuristicWeek } from './heuristics.mjs';
import {
  MIN_POSTS,
  buildWeek,
  currentSlot,
  engagementRate,
  nextOptimal,
  upcoming,
  usablePosts,
  weekMatrix,
} from './score.mjs';
import { localParts } from './time.mjs';

export const FORMATS = ['image', 'carousel', 'video', 'pin'];

// présence des abonnés par créneau, ramenée à 0-100
const activityMatrix = (values, tz) => {
  if (!values?.length) {
    return null;
  }
  const slots = Array.from({ length: 168 }, () => []);
  for (const [at, online] of values) {
    const { day, hour } = localParts(at, tz);
    slots[day * 24 + hour].push(online);
  }
  const means = slots.map((p) =>
    p.length ? p.reduce((a, b) => a + b, 0) / p.length : null
  );
  const known = means.filter((p) => p !== null);
  const max = Math.max(...known);
  const mean = known.reduce((a, b) => a + b, 0) / known.length;
  return max > 0 ? means.map((p) => ((p ?? mean) / max) * 100) : null;
};

const channelInfo = (p) => ({
  id: p.id,
  network: p.network,
  name: p.name,
  state: p.state,
  message: p.message,
  posts: p.posts,
  syncedAt: p.synced_at ? new Date(p.synced_at).toISOString() : null,
  retryAt: p.retry_at ? new Date(p.retry_at).toISOString() : null,
});

// « mix » : tous les publics à la fois, selon leur poids
const audiencesOf = ({ defaultTz, targets }) => {
  const main = { tz: defaultTz, weight: 1 };
  const weighted = targets.filter((p) => p.weight > 0);
  return new Map([
    ...(weighted.length ? [['mix', [main, ...weighted]]] : []),
    ...[main, ...targets].map(({ tz }) => [tz, [{ tz, weight: 1 }]]),
  ]);
};

// D'où vient la référence : ce que l'interface doit toujours pouvoir citer.
const referenceInfo = (benchmark, format) =>
  benchmark
    ? {
        kind: 'community',
        label: benchmark.label,
        revised: benchmark.revised,
        period: benchmark.period,
        scope: benchmark.scope,
        byFormat: !!benchmark.matrices[format],
        sources: benchmark.sources.map(({ name, url, published, period, sample }) => ({
          name, url, published, period, sample,
        })),
      }
    : { kind: 'heuristic', label: 'Repères généraux', revised: null, period: null, scope: null, byFormat: false, sources: [] };

export const createAdvice = ({ store, sync, benchmarks, config }) => ({
  status: () => {
    const last = Number(store.getMeta('synced_at')) || null;
    return {
      enabled: true,
      now: new Date().toISOString(),
      timezone: config.defaultTz,
      audiences: [...audiencesOf(config).keys()],
      syncing: sync.isRunning(),
      syncedAt: last ? new Date(last).toISOString() : null,
      refreshInSeconds: Math.ceil(sync.cooldown() / 1000),
      error: store.getMeta('postiz_error')
        ? 'Base Postiz injoignable : dernier historique connu'
        : null,
      channels: store.channels().map(channelInfo),
    };
  },

  // null si le compte n'est pas (encore) connu
  advice: ({ channelId, format, audience }, now = Date.now()) => {
    const channel = store.channels().find((p) => p.id === channelId);
    if (!channel) {
      return null;
    }
    const tz = config.defaultTz;
    const all = usablePosts(store.posts(channelId), now);
    const ofFormat = format ? all.filter((p) => p.format === format) : all;
    // trop peu de publications de ce type : on s'appuie sur tout le compte
    const byFormat = !!format && ofFormat.length >= MIN_POSTS;
    const posts = byFormat ? ofFormat : all;

    const benchmark = benchmarks.get(channel.network);
    const zones = audiencesOf(config).get(audience);
    const { hours, n, weight, level } = buildWeek({
      posts,
      week: benchmark
        ? benchmark.matrices[format] || benchmark.matrices.all
        : heuristicWeek(channel.network),
      tz,
      audience: zones,
      activity: activityMatrix(channel.activity, tz),
      priorPosts: config.priorPosts,
      now,
    });
    const rates = posts.map(engagementRate).filter((p) => p !== null);

    return {
      channel: channelInfo(channel),
      timezone: tz,
      audience,
      format: format || null,
      priorPosts: config.priorPosts,
      layers: {
        reference: referenceInfo(benchmark, format),
        account: {
          n,
          // les mêmes publications, les anciennes comptant moins
          weight,
          // les publications du type demandé, même quand elles ne suffisent pas
          formatPosts: format ? ofFormat.length : null,
          basis: byFormat ? 'format' : 'channel',
          level,
          followersActivity: !!channel.activity,
          syncedAt: channelInfo(channel).syncedAt,
        },
        calendar: {
          zones: zones.map((p) => ({ ...p, calendar: calendarOf(p.tz) })),
        },
      },
      averageEngagement: rates.length
        ? Math.round((rates.reduce((a, b) => a + b, 0) / rates.length) * 1e4) / 1e4
        : null,
      current: currentSlot(hours),
      recommended: nextOptimal(hours),
      upcoming: upcoming(hours),
      matrix: weekMatrix(hours),
    };
  },
});
