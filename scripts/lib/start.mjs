// Étapes 5 et 6 : conteneurs, puis vérification HTTP.
import { EXIT, StepError, mask } from './output.mjs';
import { run } from './proc.mjs';
import { compose, containers, localUrl, publicUrl, timingUrl } from './stack.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const POLL_MS = 2000;

const label = ({ state, health, exitCode }) =>
  state === 'exited'
    ? exitCode === 0
      ? 'terminé'
      : `arrêté (code ${exitCode})`
    : state === 'running'
    ? { healthy: 'healthy', unhealthy: 'unhealthy', starting: 'starting' }[health] || 'running'
    : state;

// `once` : services qui préparent quelque chose puis s'arrêtent. `checked` : ceux
// à qui Compose donne une sonde ; juste après le lancement, Docker n'en dit
// encore rien. Une image peut aussi avoir la sienne (p.health).
const isReady = (p, { once, checked }) =>
  once.has(p.service)
    ? p.state === 'exited' && p.exitCode === 0
    : p.state === 'running' && (p.health ? p.health === 'healthy' : !checked.has(p.service));

const showLogs = async (report, service) => {
  report.error(`Dernières lignes de ${service} :`);
  const { stdout, stderr } = await compose(
    ['logs', '--no-color', '--no-log-prefix', '--tail', '30', service],
    { timeout: 10_000 }
  );
  for (const line of (stdout + stderr).split('\n').filter((p) => p.trim())) {
    report.raw(`    | ${line.slice(0, 400)}`);
  }
};

const prepareImages = async (report, { profiles, rebuild }) => {
  const { code, stdout, stderr } = await compose(['config', '--format', 'json'], { profiles });
  if (code !== 0) {
    throw new StepError(EXIT.environment, `Configuration Compose invalide : ${mask(stderr).trim().slice(0, 300)}`);
  }
  // contient des secrets : lu ici, jamais affiché
  const { services } = JSON.parse(stdout);
  const toBuild = [];
  const toPull = [];
  for (const [name, service] of Object.entries(services)) {
    const found = await run('docker', ['image', 'inspect', '--format', '{{.Id}}', service.image]);
    if (service.build ? rebuild || found.code !== 0 : found.code !== 0) {
      (service.build ? toBuild : toPull).push(name);
    }
  }

  // à part, et sans le délai des conteneurs : la durée dépend de la connexion
  if (toPull.length) {
    report.info(`Téléchargement des images de ${toPull.join(', ')} (la première fois seulement)…`);
    const from = Date.now();
    let shown = from;
    const layers = new Map();
    const pulled = await compose(['pull', ...toPull], {
      profiles,
      timeout: 60 * 60_000,
      env: { COMPOSE_PROGRESS: 'plain' },
      onLine: (line) => {
        const found = line.match(/([0-9a-f]{12})\s+(\S+)/);
        if (found && layers.get(found[1]) !== found[2]) {
          // une ligne par changement d'état, pas par mégaoctet
          layers.set(found[1], found[2]);
          report.detail(line.trim());
        } else if (!found) {
          report.detail(line.trim());
        }
        if (Date.now() - shown > 10_000) {
          shown = Date.now();
          report.wait(`téléchargement, ${Math.round((shown - from) / 1000)} s : ${line.trim().slice(0, 100)}`);
        }
      },
    });
    if (pulled.code !== 0) {
      throw new StepError(EXIT.container, `Téléchargement impossible : ${pulled.stderr.trim().split('\n').at(-1).slice(0, 200)}`, [
        /manifest|not found/i.test(pulled.stderr)
          ? 'Cette version n’existe pas (ou plus) : corrigez son numéro dans compose/'
          : 'Vérifiez la connexion Internet puis relancez : ce qui est déjà reçu est gardé',
      ]);
    }
    report.ok(`Images téléchargées en ${Math.round((Date.now() - from) / 1000)} s`);
  }
  for (const name of toBuild) {
    report.info(
      `Construction de l’image de ${name}${name === 'postiz' ? ' (environ 5 minutes, 4 Go de mémoire libre)' : ''}…`
    );
    let shown = Date.now();
    const built = await compose(['build', '--progress', 'plain', name], {
      profiles,
      timeout: 45 * 60_000,
      env: { DOCKER_BUILDKIT: '1' },
      onLine: (line) => {
        report.detail(line);
        if (Date.now() - shown > 15_000) {
          shown = Date.now();
          report.wait(`construction en cours : ${line.replace(/^#\d+\s+/, '').slice(0, 120)}`);
        }
      },
    });
    if (built.code !== 0) {
      throw new StepError(EXIT.container, `La construction de ${name} a échoué`, [
        'Le détail est dans .cache/logs/postiz-start.log',
      ]);
    }
    report.ok(`Image de ${name} prête`);
  }
  const once = new Set(
    Object.values(services).flatMap((p) =>
      Object.entries(p.depends_on || {})
        .filter(([, { condition }]) => condition === 'service_completed_successfully')
        .map(([name]) => name)
    )
  );
  const checked = new Set(
    Object.entries(services)
      .filter(([, p]) => p.healthcheck && !p.healthcheck.disable)
      .map(([name]) => name)
  );
  return { services: Object.keys(services), kinds: { once, checked } };
};

export const startContainers = async (report, { profiles, rebuild, timeout }) => {
  const { services, kinds } = await prepareImages(report, { profiles, rebuild });
  report.info(`Services : ${services.join(', ')}`);

  // un profil retiré : ses conteneurs s'arrêtent, leurs données restent
  const before = await containers();
  const extra = (before.list || [])
    .filter((p) => p.state === 'running' && !services.includes(p.service))
    .map((p) => p.service);
  if (extra.length) {
    report.info(`Hors des profils demandés, arrêtés : ${extra.join(', ')}`);
    await compose(['stop', ...extra], { timeout: 60_000 });
  }

  let up = null;
  const started = Date.now();
  const elapsed = () => Math.round((Date.now() - started) / 1000);
  compose(['up', '-d', '--remove-orphans'], {
    profiles,
    timeout: 0,
    env: { COMPOSE_PROGRESS: 'plain' },
    onLine: (line) => report.detail(line.trim()),
  }).then((result) => (up = result));

  const seen = new Map();
  const restarts = new Map();
  // vus actifs pendant ce lancement : un arrêt plus ancien n'est pas un échec
  const active = new Set();
  let spoke = Date.now();
  for (;;) {
    const finished = up;
    const { list = [], error } = await containers({ profiles, timeout: 10_000 });
    if (error) {
      report.detail(error);
    }
    const current = list.filter((p) => services.includes(p.service));
    for (const p of current) {
      const text = label(p);
      // « créé », ou arrêté depuis un lancement précédent : rien à annoncer
      const matters =
        p.state !== 'created' && (p.state !== 'exited' || finished || active.has(p.service));
      if (matters && seen.get(p.service) !== text) {
        report[isReady(p, kinds) ? 'ok' : 'wait'](`${p.service} : ${text} (${elapsed()} s)`);
        spoke = Date.now();
        seen.set(p.service, text);
      }
      if (['running', 'restarting'].includes(p.state)) {
        active.add(p.service);
      }
      if (p.state === 'restarting') {
        restarts.set(p.service, (restarts.get(p.service) || 0) + 1);
      }
    }

    const broken = current.filter(
      (p) =>
        p.health === 'unhealthy' ||
        p.state === 'dead' ||
        (p.state === 'exited' && p.exitCode !== 0 && (finished || active.has(p.service))) ||
        restarts.get(p.service) >= 3
    );
    if (broken.length) {
      for (const p of broken) {
        await showLogs(report, p.service);
      }
      throw new StepError(
        EXIT.container,
        `Conteneur en échec : ${broken.map((p) => `${p.service} (${label(p)})`).join(', ')}`,
        [`Journal complet : scripts/pf postiz logs ${broken[0].service}`]
      );
    }
    if (finished && finished.code !== 0) {
      const lines = finished.stderr.split('\n').map((p) => p.trim()).filter(Boolean);
      throw new StepError(EXIT.container, `docker compose up a échoué : ${lines.at(-1)?.slice(0, 300)}`);
    }
    if (finished && services.every((name) => current.some((p) => p.service === name && isReady(p, kinds)))) {
      report.ok(`${services.length} services prêts en ${elapsed()} s`);
      return;
    }
    if (elapsed() >= timeout) {
      const pending = services.filter((name) => !current.some((p) => p.service === name && isReady(p, kinds)));
      for (const name of pending.filter((p) => current.some((c) => c.service === p && c.state !== 'created')).slice(0, 2)) {
        await showLogs(report, name);
      }
      throw new StepError(EXIT.timeout, `Toujours pas prêts après ${timeout} s : ${pending.join(', ')}`, [
        'Attendre plus longtemps : --timeout 600',
      ]);
    }
    if (Date.now() - spoke > 10_000) {
      spoke = Date.now();
      const pending = services.filter((name) => !current.some((p) => p.service === name && isReady(p, kinds)));
      report.wait(`${elapsed()}s / ${timeout}s, en attente de ${pending.join(', ') || 'Compose'}`);
    }
    await sleep(POLL_MS);
  }
};

const get = async (url, { redirect = 'manual' } = {}) => {
  const from = Date.now();
  try {
    const response = await fetch(url, { redirect, signal: AbortSignal.timeout(8000) });
    await response.arrayBuffer();
    return { status: response.status, ms: Date.now() - from };
  } catch (error) {
    return { status: 0, error: error.cause?.code || error.name };
  }
};

export const checkHttp = async (report, { profiles, env }) => {
  const targets = [
    ['Interface', `${localUrl(env)}/`],
    ['API', `${localUrl(env)}/api/`],
    ...(profiles.includes('timing') ? [['Meilleurs horaires', `${timingUrl(env)}/status`]] : []),
  ];
  for (const [name, url] of targets) {
    let answer;
    for (let i = 0; i < 5; i++) {
      answer = await get(url);
      if (answer.status && answer.status < 400) {
        break;
      }
      await sleep(2000);
    }
    if (!answer.status || answer.status >= 400) {
      throw new StepError(EXIT.http, `${name} ne répond pas correctement (${answer.error || `HTTP ${answer.status}`})`, [
        'scripts/pf postiz logs postiz',
      ]);
    }
    report.ok(`${name} : HTTP ${answer.status} en ${answer.ms} ms`);
  }

  const address = publicUrl(env);
  if (address && !/^https?:\/\/(localhost|127\.)/.test(address)) {
    const answer = await get(address);
    if (answer.status && answer.status < 500) {
      report.ok(`Adresse publique : HTTP ${answer.status}`);
    } else {
      report.warn(`Adresse publique injoignable (${answer.error || `HTTP ${answer.status}`}) : voir scripts/pf postiz logs cloudflared`);
    }
  }
};
