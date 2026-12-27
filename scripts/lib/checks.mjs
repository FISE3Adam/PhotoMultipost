// Étapes 1 à 4 : environnement, WSL2, Docker Desktop, moteur Docker (dont le
// choix et la sonde sont dans engine.mjs).
import { readFileSync, statfsSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename } from 'node:path';
import {
  DAEMON_HINTS, PROBE_MS, chooseEngine, desktopPath, findBlocker, findDocker, firstLine, ownDaemonStopped, probeEngine,
  showLastingFix,
} from './engine.mjs';
import { EXIT, StepError } from './output.mjs';
import { launch, run } from './proc.mjs';
import { ROOT, platform, publishedPorts, readEnv, setting, windowsTool } from './stack.mjs';

const REQUIRED = [
  'MAIN_URL',
  'FRONTEND_URL',
  'NEXT_PUBLIC_BACKEND_URL',
  'JWT_SECRET',
  'CLOUDFLARE_TUNNEL_TOKEN',
];
const GIB = 1024 ** 3;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- 1/6

const isFree = (port) =>
  new Promise((resolve) => {
    const server = createServer();
    server.once('error', (error) => resolve(error.code !== 'EADDRINUSE'));
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () =>
      server.close(() => resolve(true))
    );
  });

// Qui écoute côté Windows : { port: programme }
const windowsListeners = async (report, ports) => {
  if (!platform.hasWindowsTools) {
    return new Map();
  }
  const { code, stdout, stderr, timedOut } = await run(
    windowsTool('netstat.exe'),
    ['-ano', '-p', 'TCP'],
    { timeout: 8000 }
  );
  if (code !== 0) {
    report.warn(`Ports côté Windows non vérifiés (${timedOut ? 'netstat ne répond pas' : firstLine(stderr) || `code ${code}`})`);
  }
  const pids = new Map();
  for (const line of stdout.split('\n')) {
    // l'adresse distante « :0 » désigne une écoute, quelle que soit la langue
    const found = line.match(/TCP\s+(\S+):(\d+)\s+\S+:0\s+\S+\s+(\d+)/);
    if (found && ports.includes(Number(found[2])) && /^(127\.0\.0\.1|0\.0\.0\.0)$/.test(found[1])) {
      pids.set(Number(found[2]), found[3]);
    }
  }
  const names = new Map();
  await Promise.all(
    [...pids].map(async ([port, pid]) => {
      const { stdout: csv } = await run(
        windowsTool('tasklist.exe'),
        ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        { timeout: 8000 }
      );
      const name = csv.match(/^"([^"]+)"/m)?.[1] || 'programme inconnu';
      // relais de Docker Desktop et de WSL : le vrai occupant est vu ailleurs
      if (!/^(com\.docker\.|docker|wslrelay|wslhost)/i.test(name)) {
        names.set(port, `${name} (Windows, PID ${pid})`);
      }
    })
  );
  return names;
};

const linuxListener = async (port) => {
  if (platform.isWindows) {
    return null;
  }
  const { stdout } = await run('ss', ['-Hltnp', `sport = :${port}`], { timeout: 4000 });
  const found = stdout.match(/\(\("([^"]+)",pid=(\d+)/);
  if (!found) {
    return null;
  }
  // ss donne le nom d'un fil d'exécution ; le programme est dans /proc
  let name = found[1];
  try {
    name = basename(readFileSync(`/proc/${found[2]}/cmdline`, 'utf8').split('\0')[0]) || name;
  } catch {
    // terminé entre-temps, ou appartient à un autre utilisateur
  }
  return `${name} (PID ${found[2]})`;
};

const checkPorts = async (report, profiles, env, engine) => {
  const wanted = publishedPorts(profiles, env);
  const ports = wanted.map((p) => p.port);
  const twice = ports.find((p, index) => ports.indexOf(p) !== index);
  if (twice) {
    throw new StepError(EXIT.port, `Le port ${twice} est attribué deux fois dans .env`);
  }

  // les conteneurs déjà en place : les nôtres ne sont pas un conflit
  const owners = new Map();
  if (engine.ready) {
    const active = ['--filter', 'status=running', '--filter', 'status=restarting'];
    const { stdout: ids } = await run('docker', ['ps', '-q', ...active], { timeout: PROBE_MS });
    // ports déclarés, pas ceux de « docker ps » : un conteneur qui redémarre en
    // boucle garde le sien sans l'afficher
    const { stdout } = await run(
      'docker',
      ['inspect', '--format',
        '{{.Name}}\t{{index .Config.Labels "com.docker.compose.project.working_dir"}}\t{{json .HostConfig.PortBindings}}',
        ...ids.split('\n').filter(Boolean)],
      { timeout: PROBE_MS }
    );
    for (const line of stdout.split('\n').filter(Boolean)) {
      const [name, directory, bindings] = line.split('\t');
      for (const { HostPort } of Object.values(JSON.parse(bindings) || {}).flat().filter(Boolean)) {
        owners.set(Number(HostPort), { name: name.slice(1), ours: directory === ROOT });
      }
    }
  }
  const windows = await windowsListeners(report, ports);
  const conflicts = [];
  for (const { port, name } of wanted) {
    const owner = owners.get(port);
    if (owner?.ours) {
      report.detail(`port ${port} : déjà utilisé par cette pile (${owner.name})`);
      continue;
    }
    const holder =
      (owner && `conteneur ${owner.name}`) ||
      windows.get(port) ||
      ((await isFree(port)) ? null : (await linuxListener(port)) || 'processus non identifié (autre utilisateur ?)');
    if (holder) {
      conflicts.push({ port, name, holder });
    } else {
      report.detail(`port ${port} : libre`);
    }
  }
  if (conflicts.length) {
    throw new StepError(
      EXIT.port,
      conflicts.map((p) => `Port 127.0.0.1:${p.port} occupé par ${p.holder}`).join(' ; '),
      conflicts.map((p) =>
        p.name
          ? `Arrêtez ce programme, ou choisissez un autre port dans .env (${p.name}=…)`
          : 'Arrêtez ce programme'
      )
    );
  }
  report.ok(`Ports libres ou déjà à nous : ${ports.join(', ')}`);
};

export const checkEnvironment = async (report, { profiles }) => {
  report.info(`Système : ${platform.name}, Node ${process.versions.node}`);
  if (platform.isWsl && !platform.hasWindowsTools) {
    report.warn('Disque C: inaccessible depuis WSL2 : impossible de vérifier Windows ou d’ouvrir Docker Desktop d’ici');
    report.info('  Réparer : « wsl --shutdown » dans PowerShell (ferme toutes les distributions), jamais fait automatiquement');
  }

  await chooseEngine(report);
  const docker = findDocker();
  // ne contacte pas le moteur : répond même s'il est figé
  const cli = docker.path
    ? await run('docker', ['--version'], { timeout: 8000 })
    : { code: null, stdout: '' };
  const cliReady = cli.code === 0 && /version/i.test(cli.stdout);
  if (cliReady) {
    const plugin = await run('docker', ['compose', 'version', '--short'], { timeout: 8000 });
    if (plugin.code !== 0) {
      throw new StepError(EXIT.environment, 'Extension « docker compose » absente', [
        'Mettez Docker Desktop à jour',
      ]);
    }
    const context = await run('docker', ['context', 'show'], { timeout: 8000 });
    report.ok(
      `${cli.stdout.trim().replace(/, build.*/, '')}, Compose ${plugin.stdout.trim()}, contexte « ${context.stdout.trim()} »`
    );
  } else if (platform.isWsl) {
    report.wait('Commande docker de Linux absente : normal si Docker Desktop est arrêté (il la fournit à WSL2)');
    if (docker.windows) {
      report.detail(`ignorée, car elle lance docker.exe : ${docker.windows}`);
    }
  } else {
    throw new StepError(EXIT.environment, 'Commande docker introuvable', [
      'Installez Docker Desktop : https://docs.docker.com/desktop/',
    ]);
  }

  const env = readEnv();
  if (!env) {
    throw new StepError(EXIT.environment, 'Fichier .env absent', [
      'cp .env.example .env, puis remplissez-le',
    ]);
  }
  const missing = REQUIRED.filter((p) => !setting(env, p));
  if (missing.length) {
    throw new StepError(
      EXIT.environment,
      `Réglages absents ou vides dans .env : ${missing.join(', ')}`,
      ['Voir les explications dans .env.example']
    );
  }
  report.ok(`.env : ${REQUIRED.length} réglages obligatoires présents (valeurs non affichées)`);

  const disk = statfsSync(ROOT);
  const free = (disk.bavail * disk.bsize) / GIB;
  if (free < 2) {
    throw new StepError(EXIT.environment, `Disque presque plein : ${free.toFixed(1)} Go libres (minimum 2)`, [
      'docker system df montre ce que Docker occupe',
    ]);
  }
  report[free < 10 ? 'warn' : 'ok'](`Espace disque libre : ${free.toFixed(0)} Go`);

  const engine = cliReady
    ? await probeEngine()
    : { ready: false, missing: true, state: 'commande docker de Linux absente' };
  await checkPorts(report, profiles, env, engine);
  return { engine };
};

// ---------------------------------------------------------------- 2/6

export const checkWsl = async (report, { engine }) => {
  if (!platform.isWsl && !platform.isWindows) {
    report.ok('Pas de WSL2 sur ce système');
    return;
  }
  if (!platform.hasWindowsTools) {
    report[engine.ready ? 'info' : 'warn']('État de WSL2 non vérifiable : le disque C: est inaccessible');
    return;
  }
  if (engine.ready) {
    report.ok('Moteur Docker déjà joignable : WSL2 fonctionne');
    return;
  }

  const wsl = windowsTool('wsl.exe');
  const list = await run(wsl, ['-l', '-v'], { timeout: 8000 });
  if (list.missing || list.timedOut || list.code !== 0) {
    report.warn(
      list.timedOut
        ? 'wsl.exe ne répond pas (8 s) : WSL2 est probablement bloqué'
        : `wsl.exe indisponible ${firstLine(list.stderr || list.stdout)}`
    );
    if (list.timedOut) {
      report.info('Aide : dans PowerShell, « wsl --shutdown » puis relancez (ferme toutes les distributions)');
    }
  } else {
    // « * Ubuntu   Running   2 » : le nom d'état peut être traduit, pas la forme
    const distros = list.stdout
      .split('\n')
      .slice(1)
      .map((p) => p.match(/^\s*(\*)?\s*(\S+)\s+(\S.*?)\s+(\d)\s*$/))
      .filter(Boolean)
      .map(([, , name, state, version]) => ({ name, state, version }));
    for (const p of distros) {
      report.detail(`distribution ${p.name} : ${p.state}, WSL${p.version}`);
      if (p.version === '1' && p.name === process.env.WSL_DISTRO_NAME) {
        report.warn(`${p.name} est en WSL1 : Docker Desktop exige WSL2 (wsl --set-version ${p.name} 2)`);
      }
    }
    const docker = distros.find((p) => p.name === 'docker-desktop');
    if (!docker) {
      report.warn('Distribution « docker-desktop » absente : Docker Desktop n’a jamais démarré, ou n’utilise pas WSL2');
    } else {
      report.ok(`WSL2 répond, distribution docker-desktop : ${docker.state}`);
    }
  }

  // absent d'une installation par utilisateur, et souvent arrêté : indicatif
  const service = await run(windowsTool('sc.exe'), ['query', 'com.docker.service'], { timeout: 5000 });
  const running = /:\s*4\s/.test(service.stdout);
  report.detail(
    service.code === 0
      ? `service Windows com.docker.service : ${running ? 'démarré' : 'arrêté (sans effet avec WSL2)'}`
      : 'service Windows com.docker.service : non installé (installation par utilisateur)'
  );
};

// ---------------------------------------------------------------- 3/6

const isDesktopRunning = async () => {
  const { stdout } = await run(
    windowsTool('tasklist.exe'),
    ['/FI', 'IMAGENAME eq Docker Desktop.exe', '/FO', 'CSV', '/NH'],
    { timeout: 8000 }
  );
  return /Docker Desktop\.exe/i.test(stdout);
};

// Windows natif : l'erreur inverse, une adresse de Linux.
const checkWindowsContext = async () => {
  if (!platform.isWindows || process.env.DOCKER_HOST) {
    return;
  }
  const { code, stdout } = await run(
    'docker',
    ['context', 'inspect', '--format', '{{.Name}}\t{{.Endpoints.docker.Host}}'],
    { timeout: 8000 }
  );
  const [name, host = ''] = stdout.trim().split('\t');
  if (code === 0 && host.startsWith('unix:')) {
    throw new StepError(
      EXIT.docker,
      `Contexte Docker « ${name} » incohérent : ${host} n’existe pas sous ${platform.name}`,
      ['docker context use desktop-linux']
    );
  }
};

export const ensureDesktop = async (report, { engine, canLaunch }) => {
  if (engine.ready) {
    report.ok(`Moteur Docker ${engine.version} déjà prêt`);
    showLastingFix(report);
    return;
  }
  if (engine.denied) {
    // un moteur tourne : ouvrir Docker Desktop n'y changerait rien
    const { message, hints } = await findBlocker(engine);
    throw new StepError(EXIT.docker, message, hints);
  }
  if (!engine.missing) {
    await checkWindowsContext();
  }
  if (!platform.hasWindowsTools) {
    report.warn(
      platform.isWsl
        ? 'Ouvrez Docker Desktop depuis Windows : le disque C: est inaccessible d’ici'
        : 'Docker Desktop n’est pas géré sur ce système : démarrez le moteur (sudo systemctl start docker)'
    );
    return;
  }
  if (await isDesktopRunning()) {
    report.wait('Docker Desktop est ouvert, mais son moteur n’est pas encore prêt');
    return;
  }
  const exe = desktopPath();
  if (!exe && ownDaemonStopped()) {
    throw new StepError(EXIT.docker, 'Le moteur Docker installé dans cette distribution ne répond pas', DAEMON_HINTS);
  }
  if (!exe) {
    throw new StepError(EXIT.docker, 'Docker Desktop introuvable', [
      'Indiquez son emplacement : DOCKER_DESKTOP_EXE="/mnt/c/…/Docker Desktop.exe"',
    ]);
  }
  if (!canLaunch) {
    report.warn('Docker Desktop est arrêté, et son lancement est désactivé (--skip-docker-start ou --doctor)');
    return;
  }
  report.info('Docker Desktop est arrêté : lancement…');
  const error = await launch(exe);
  if (error) {
    throw new StepError(EXIT.docker, `Docker Desktop n’a pas pu être lancé : ${error}`);
  }
  report.ok('Docker Desktop lancé, une seule fois');
};

// ---------------------------------------------------------------- 4/6

const STUCK_MS = 60_000;
// L'intégration WSL2 suit le moteur de quelques secondes. S'il tournait déjà
// avant ce lancement, elle devrait être là : on conclut plus vite.
const GRACE_MS = { running: 3000, starting: 20_000 };

export const waitEngine = async (report, { engine, timeout }) => {
  if (engine.ready) {
    report.ok('API Docker prête');
    return;
  }
  const started = Date.now();
  const elapsed = () => Math.round((Date.now() - started) / 1000);
  let helped = false;
  let last = engine;
  let blocked = null;
  for (let attempt = 0; elapsed() < timeout; attempt++) {
    // la commande docker peut n'apparaître que maintenant
    await chooseEngine(report);
    last = await probeEngine();
    if (last.ready) {
      report.ok(`API Docker prête (moteur ${last.version}) après ${elapsed()} s`);
      showLastingFix(report);
      return;
    }
    const blocker = await findBlocker(last);
    blocked = blocker && { grace: attempt ? GRACE_MS.starting : GRACE_MS.running, since: Date.now(), ...blocked, ...blocker };
    if (blocked && Date.now() - blocked.since >= blocked.grace) {
      throw new StepError(EXIT.docker, blocked.message, blocked.hints);
    }
    report.wait(`${elapsed()}s / ${timeout}s, ${last.state}${last.error ? ` : ${last.error}` : ''}`);
    if (!helped && Date.now() - started >= STUCK_MS) {
      helped = true;
      report.warn('Toujours rien après une minute. À vérifier :');
      report.info('  1. une fenêtre Docker Desktop attend peut-être une réponse (mise à jour, UAC, conditions d’utilisation)');
      if (platform.isWsl) {
        report.info(`  2. Docker Desktop > Settings > Resources > WSL integration : « ${process.env.WSL_DISTRO_NAME || 'cette distribution'} » doit être cochée`);
      }
      report.info(`  ${platform.isWsl ? 3 : 2}. en dernier recours, dans PowerShell : « wsl --shutdown », puis relancez Docker Desktop`);
      report.info('     (ferme toutes les distributions WSL : enregistrez votre travail ; jamais fait automatiquement)');
    }
    await sleep(Math.min(3000, Math.max(0, timeout * 1000 - (Date.now() - started))));
  }
  throw new StepError(
    EXIT.timeout,
    `Le moteur Docker n’a pas répondu en ${timeout} s (${last.state})`,
    [
      'Ouvrez Docker Desktop et regardez son message',
      'Diagnostic sans rien modifier : scripts/pf postiz --doctor',
      'Attendre plus longtemps : --timeout 300',
    ]
  );
};
