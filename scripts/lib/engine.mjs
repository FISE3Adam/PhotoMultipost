// Quelle commande docker, et quel moteur. Sous WSL2, Docker Desktop fournit
// /usr/bin/docker par un lien qui pend dans le vide tant qu'il est fermé : le
// PATH mène alors au « docker » de Windows, qui lance docker.exe et répond avec
// le contexte de Windows (« desktop-linux », npipe://…). Ce n'est pas une
// erreur de réglage, et « docker context use default » n'y change rien.
//
// Tout ce qui est corrigé ici ne l'est que pour ce lancement, dans
// l'environnement du processus : ~/.docker/config.json n'est jamais modifié.
import { accessSync, closeSync, constants, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { EXIT, StepError } from './output.mjs';
import { run } from './proc.mjs';
import { platform } from './stack.mjs';

export const PROBE_MS = 6000;
const DEFAULT_SOCKET = 'unix:///var/run/docker.sock';
const isPipe = (host) => /^npipe:/i.test(host || '');

export const firstLine = (text) =>
  text.split('\n').map((p) => p.trim()).filter(Boolean)[0]?.slice(0, 180) || '';

// ---------------------------------------------------------------- commande

// D'après le contenu, pas l'emplacement : le disque C: n'est pas toujours monté
// dans /mnt/c. null : absent, lien cassé ou illisible.
const kindOf = (path) => {
  let file;
  try {
    accessSync(path, constants.X_OK);
    if (!statSync(path).isFile()) {
      return null;
    }
    file = openSync(path, 'r');
    const head = Buffer.alloc(4096);
    const text = head.toString('latin1', 0, readSync(file, head, 0, head.length, 0));
    return text.startsWith('MZ') || (text.startsWith('#!') && /\.exe\b/.test(text))
      ? 'windows'
      : 'linux';
  } catch {
    return null;
  } finally {
    if (file !== undefined) {
      closeSync(file);
    }
  }
};

const inPath = (name) =>
  (process.env.PATH || '').split(delimiter).filter(Boolean).map((p) => join(p, name));

// { path } : la commande à utiliser ; { windows } : celle de Windows, si le PATH
// la présente avant (ou à la place de) celle de Linux
export const findDocker = () => {
  if (platform.isWindows) {
    return { path: 'docker', windows: null };
  }
  let windows = null;
  for (const path of inPath('docker')) {
    const kind = kindOf(path);
    if (kind === 'linux') {
      return { path, windows };
    }
    if (kind) {
      windows ??= path;
    }
  }
  return { path: null, windows };
};

// un moteur installé dans la distribution elle-même, sans Docker Desktop
const hasOwnDaemon = () => inPath('dockerd').some((p) => kindOf(p) === 'linux');

export const DAEMON_HINTS = [
  'Le démarrer : sudo service docker start (ou sudo systemctl start docker)',
  'Son état : systemctl status docker',
];

// ---------------------------------------------------------------- adresse

const inspect = async (...name) => {
  const { code, stdout } = await run(
    'docker',
    ['context', 'inspect', ...name, '--format', '{{.Name}}\t{{.Endpoints.docker.Host}}'],
    { timeout: 8000 }
  );
  const [context, host = ''] = stdout.trim().split('\t');
  return code === 0 ? { context, host } : null;
};

const configFile = () => join(process.env.DOCKER_CONFIG || join(homedir(), '.docker'), 'config.json');
const savedContext = () => {
  try {
    return JSON.parse(readFileSync(configFile(), 'utf8')).currentContext;
  } catch {
    return undefined;
  }
};

let settled = false;
let fixes = [];

// Écarte une adresse Windows (npipe://) avant tout appel au moteur. Peut être
// rappelée : ne prévient qu'une fois, et attend que la commande docker existe.
export const chooseEngine = async (report) => {
  if (platform.isWindows || settled) {
    return;
  }
  const { DOCKER_HOST } = process.env;
  if (isPipe(DOCKER_HOST)) {
    delete process.env.DOCKER_HOST;
    report.warn(`DOCKER_HOST=${DOCKER_HOST} (variable de ce terminal) : adresse de Windows, inutilisable sous ${platform.name}. Ignorée pour ce lancement`);
    fixes.push('unset DOCKER_HOST, et retirez-la du fichier qui l’exporte (~/.bashrc, ~/.profile…)');
  }

  const docker = findDocker();
  if (!docker.path) {
    return;
  }
  if (docker.windows) {
    process.env.PATH = `${dirname(docker.path)}${delimiter}${process.env.PATH}`;
    report.detail(`${docker.path} utilisé à la place de ${docker.windows} (Windows), premier dans le PATH`);
  }
  if (process.env.DOCKER_HOST) {
    settled = true;
    report.warn(`DOCKER_HOST est défini (${process.env.DOCKER_HOST}) : il passe avant le contexte`);
    return;
  }

  const current = await inspect();
  if (!current) {
    // contexte illisible (disque C: perdu…) : la sonde du moteur dira pourquoi
    return;
  }
  settled = true;
  if (!isPipe(current.host)) {
    return;
  }
  const variable = process.env.DOCKER_CONTEXT;
  const origin = variable
    ? 'DOCKER_CONTEXT, variable de ce terminal'
    : savedContext()
    ? `currentContext dans ${configFile()}`
    : 'configuration de Docker';
  report.warn(`Contexte Docker « ${current.context} » (${origin}) : ${current.host} n’existe que sous Windows, pas sous ${platform.name}`);

  process.env.DOCKER_CONTEXT = 'default';
  const local = await inspect('default');
  if (!local || isPipe(local.host)) {
    throw new StepError(EXIT.docker, 'Le contexte Docker « default » ne mène pas non plus à un moteur Linux', [
      'À regarder : docker context ls',
    ]);
  }
  report.info(`Contexte « default » (${local.host}) utilisé pour ce lancement seulement`);
  fixes.push(
    variable
      ? 'unset DOCKER_CONTEXT, et retirez-la du fichier qui l’exporte (~/.bashrc, ~/.profile…)'
      : 'docker context use default'
  );
};

// À proposer une fois le moteur joint par l'adresse corrigée, pas avant.
export const showLastingFix = (report) => {
  for (const fix of fixes) {
    report.info(`→ Pour ne plus voir cet avertissement : ${fix}`);
  }
  fixes = [];
};

// ---------------------------------------------------------------- moteur

// Une sonde du moteur, bornée : un « docker info » figé est coupé après 6 s.
export const probeEngine = async () => {
  if (!findDocker().path) {
    // surtout pas celle de Windows : elle répondrait pour un autre système
    return { ready: false, missing: true, state: 'commande docker de Linux absente' };
  }
  const { code, stdout, stderr, timedOut, missing } = await run(
    'docker',
    ['info', '--format', '{{.ServerVersion}}'],
    { timeout: PROBE_MS }
  );
  const version = stdout.trim();
  if (code === 0 && /^\d/.test(version)) {
    return { ready: true, version };
  }
  const error = firstLine(stderr || stdout);
  const denied = /permission denied/i.test(error);
  const state = missing
    ? 'commande docker absente'
    : timedOut
    ? `moteur muet (sonde coupée après ${PROBE_MS / 1000} s)`
    : /could not be found in this WSL/i.test(stderr + stdout)
    ? 'intégration WSL2 inactive'
    : denied
    ? 'accès au socket refusé'
    : /wsl/i.test(error)
    ? 'erreur WSL2'
    : /no such file|cannot find the file|cannot connect|connection refused|ENOENT/i.test(error)
    ? 'socket/pipe absent'
    : /starting|500 Internal|EOF|_ping/i.test(error)
    ? 'démarrage du moteur en cours'
    : 'moteur indisponible';
  return { ready: false, state, error, timedOut, missing, denied };
};

const readable = (path) => {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
};

export const desktopPath = () => {
  if (process.env.DOCKER_DESKTOP_EXE) {
    return existsSync(process.env.DOCKER_DESKTOP_EXE) ? process.env.DOCKER_DESKTOP_EXE : null;
  }
  const drive = platform.isWindows ? 'C:\\' : '/mnt/c';
  const users = join(drive, 'Users');
  const candidates = [
    join(drive, 'Program Files', 'Docker', 'Docker', 'Docker Desktop.exe'),
    ...(readable(users) ? readdirSync(users) : []).map((user) =>
      join(users, user, 'AppData', 'Local', 'Programs', 'DockerDesktop', 'Docker Desktop.exe')
    ),
  ];
  return candidates.find((p) => existsSync(p)) || null;
};

// Le moteur vu de Windows. Il répond alors que rien n'arrive jusqu'ici : c'est
// l'intégration WSL2 qui manque, pas Docker Desktop.
const windowsEngineReady = async () => {
  const desktop = platform.isWsl && platform.hasWindowsTools && desktopPath();
  const exe = desktop && join(dirname(desktop), 'resources', 'bin', 'docker.exe');
  if (!exe || !existsSync(exe)) {
    return false;
  }
  const { code, stdout } = await run(exe, ['info', '--format', '{{.ServerVersion}}'], { timeout: PROBE_MS });
  return code === 0 && /^\d/.test(stdout.trim());
};

const socketState = async () => {
  const host = process.env.DOCKER_HOST || (findDocker().path && (await inspect())?.host) || DEFAULT_SOCKET;
  if (!host.startsWith('unix://')) {
    return {}; // tcp:// ou ssh:// : rien à regarder sur ce disque
  }
  const path = host.slice('unix://'.length);
  try {
    if (!statSync(path).isSocket()) {
      return { path, invalid: true };
    }
  } catch (error) {
    // un lien cassé compte comme absent
    return error.code === 'EACCES' ? { path, denied: true } : { path, absent: true };
  }
  try {
    accessSync(path, constants.R_OK | constants.W_OK);
    return { path };
  } catch {
    return { path, denied: true };
  }
};

// Une cause qu'attendre ne réglera pas : { message, hints }, sinon null.
export const findBlocker = async (probe) => {
  if (platform.isWindows) {
    return null;
  }
  const socket = await socketState();
  if (socket.invalid) {
    return {
      message: `${socket.path} existe mais n’est pas un socket`,
      hints: [`À regarder : ls -la ${socket.path}`],
    };
  }
  if (socket.denied || probe.denied) {
    return {
      message: `Accès refusé à ${socket.path || 'l’adresse du moteur Docker'}`,
      hints: [
        'Ajoutez-vous au groupe docker : sudo usermod -aG docker "$USER", puis ouvrez un nouveau terminal',
        ...(socket.path ? [`À regarder : ls -la ${socket.path} ; id -nG`] : []),
      ],
    };
  }
  if ((probe.missing || socket.absent) && (await windowsEngineReady())) {
    const distro = process.env.WSL_DISTRO_NAME || 'cette distribution';
    return {
      message: `Docker Desktop fonctionne sous Windows, mais pas dans ${distro} : ${
        probe.missing ? 'commande docker' : socket.path
      } absent${probe.missing ? 'e' : ''}`,
      hints: [
        `Docker Desktop > Settings > Resources > WSL integration : cochez « ${distro} », puis Apply & restart`,
        ...(hasOwnDaemon() ? ['Ou, pour le moteur installé dans la distribution :', ...DAEMON_HINTS] : []),
        'À regarder : docker context ls ; ls -la /var/run/docker.sock /usr/bin/docker',
      ],
    };
  }
  return null;
};

// Pas de Docker Desktop à ouvrir, mais un moteur à démarrer soi-même.
export const ownDaemonStopped = () => !platform.isWindows && hasOwnDaemon();
