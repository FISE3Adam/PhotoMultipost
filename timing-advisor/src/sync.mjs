// Synchronisation en arrière-plan : un compte après l'autre, un échec n'arrête
// pas les autres et ne touche pas à l'historique déjà lu.
import { NETWORKS, SyncError, missingScopes } from './networks.mjs';

const log = (message) => console.log(`${new Date().toISOString()} ${message}`);

export const createSync = ({ store, postiz, networks = NETWORKS, config }) => {
  let running = null;

  const fetchPosts = async (channel) => {
    const { fetch } = networks[channel.network];
    const read = (p) => fetch({ id: p.accountId, token: p.token });
    let current = channel;
    if (!current.expired) {
      try {
        return await read(current);
      } catch (error) {
        if (error.state !== 'token') {
          throw error;
        }
      }
    }
    // expiré ou refusé : Postiz le renouvelle, puis un seul nouvel essai
    current = await postiz.renew(channel).catch(() => null);
    if (!current || current.expired || current.refreshNeeded) {
      throw new SyncError(
        'reconnect',
        'Accès expiré : reconnectez ce compte dans Postiz'
      );
    }
    return read(current);
  };

  const syncChannel = async (channel) => {
    const now = Date.now();
    const fail = (state, message, retryAt = null) => {
      store.setState(channel.id, { state, message, retryAt, now });
      log(`${channel.network} : ${state}${message ? ` (${message})` : ''}`);
    };

    if (!networks[channel.network]) {
      return fail('unsupported', "Réseau non suivi par l'indicateur");
    }
    if (channel.disabled) {
      return fail('disabled', 'Compte désactivé dans Postiz');
    }
    if (channel.refreshNeeded) {
      return fail('reconnect', 'Accès expiré : reconnectez ce compte dans Postiz');
    }
    if (channel.token.startsWith('enc:')) {
      return fail('error', 'Jetons chiffrés dans Postiz : lecture impossible');
    }
    const missing = missingScopes(channel.network, channel.scopes);
    if (missing.length) {
      return fail(
        'scope',
        `Autorisation manquante (${missing.join(', ')}) : reconnectez ce compte dans Postiz`
      );
    }

    try {
      const { posts, activity = null, note = null, activityNote = null } =
        await fetchPosts(channel);
      store.saveSync(channel.id, {
        posts,
        activity,
        message:
          [
            !posts.length && 'Aucune publication sur les 12 derniers mois',
            note,
            activityNote,
          ]
            .filter(Boolean)
            .join('. ') || null,
        now: Date.now(),
      });
      log(`${channel.network} : ${posts.length} publications lues`);
    } catch (error) {
      if (error instanceof SyncError) {
        return fail(error.state, error.message, error.retryAt);
      }
      console.error(error.stack);
      fail('error', 'Erreur interne, voir les journaux de timing-advisor');
    }
  };

  const syncAll = async () => {
    let channels;
    try {
      channels = await postiz.channels();
    } catch (error) {
      store.setMeta('postiz_error', error.code || error.message);
      log(`base Postiz injoignable (${error.code || error.message})`);
      return;
    }
    store.setMeta('postiz_error', '');
    store.setChannels(channels);
    const retryAt = new Map(store.channels().map((p) => [p.id, p.retry_at]));
    for (const channel of channels) {
      // une limite de débit se respecte aussi pour une demande manuelle
      if ((retryAt.get(channel.id) || 0) <= Date.now()) {
        await syncChannel(channel);
      }
    }
    store.setMeta('synced_at', Date.now());
  };

  const start = () => {
    running ??= syncAll()
      .catch((error) => console.error(error.stack))
      .finally(() => (running = null));
    return running;
  };

  const lastRun = () => Number(store.getMeta('synced_at')) || 0;

  return {
    start,
    isRunning: () => !!running,
    // la dernière passe, réussie ou non, compte : pas de rafale au redémarrage
    due: () => Date.now() - lastRun() >= config.syncIntervalMs,
    // demande manuelle : 0 si acceptée, sinon l'attente en millisecondes
    refresh: () => {
      const last = Number(store.getMeta('refreshed_at')) || 0;
      const wait = last + config.refreshCooldownMs - Date.now();
      if (running || wait > 0) {
        return Math.max(wait, 1000);
      }
      store.setMeta('refreshed_at', Date.now());
      start();
      return 0;
    },
    cooldown: () =>
      Math.max(
        0,
        (Number(store.getMeta('refreshed_at')) || 0) +
          config.refreshCooldownMs -
          Date.now()
      ),
  };
};
