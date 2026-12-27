// Réponses de l'API, calculées à la demande depuis l'historique local (quelques
// millisecondes) : le score suit l'heure sans aucun appel aux réseaux.
import {
  MIN_POSTS,
  REAL_POSTS,
  currentSlot,
  engagementRate,
  nextOptimal,
  nextStarts,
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

export const createAdvice = ({ store, sync, config }) => ({
  status: () => {
    const last = Number(store.getMeta('synced_at')) || null;
    return {
      enabled: true,
      now: new Date().toISOString(),
      timezone: config.defaultTz,
      audiences: [config.defaultTz, ...config.targetTzs],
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

    const { slots, n, source, heuristicShare } = weekMatrix({
      posts,
      network: channel.network,
      tz,
      audienceTz: audience,
      activity: activityMatrix(channel.activity, tz),
      now,
    });
    const starts = nextStarts(tz, now);
    const rates = posts.map(engagementRate).filter((p) => p !== null);

    return {
      channel: channelInfo(channel),
      timezone: tz,
      audience,
      format: format || null,
      confidence: {
        source,
        n,
        // les publications du type demandé, même quand elles ne suffisent pas
        formatPosts: format ? ofFormat.length : null,
        basis: byFormat ? 'format' : 'channel',
        heuristicShare,
        followersActivity: !!channel.activity,
        postsForReal: REAL_POSTS,
      },
      averageEngagement: rates.length
        ? Math.round((rates.reduce((a, b) => a + b, 0) / rates.length) * 1e4) / 1e4
        : null,
      current: currentSlot(slots, tz, now),
      recommended: nextOptimal(slots, tz, now),
      upcoming: upcoming(slots, tz, now),
      // 7 jours (lundi d'abord) x 24 heures
      matrix: Array.from({ length: 7 }, (_, day) =>
        slots
          .slice(day * 24, day * 24 + 24)
          .map((p, hour) => ({ ...p, start: starts[day * 24 + hour] }))
      ),
    };
  },
});
