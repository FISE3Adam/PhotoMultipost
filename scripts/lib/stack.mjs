// Ce que le script sait de la pile : dossier, .env, profils, ports, commandes
// Compose. Une seule source pour les ports : les fichiers compose/*.yaml.
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './proc.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const LOG_FILE =
  process.env.PF_LOG_FILE || join(ROOT, '.cache/logs/postiz-start.log');

const isWindows = process.platform === 'win32';
// PF_OSRELEASE : fichier factice, pour simuler un Linux natif dans scripts/test
const isWsl =
  process.platform === 'linux' &&
  (!!process.env.WSL_DISTRO_NAME ||
    /microsoft/i.test(readFileSync(process.env.PF_OSRELEASE || '/proc/sys/kernel/osrelease', 'utf8')));
const SYSTEM32 =
  process.env.PF_SYSTEM32 || // outils factices, pour scripts/test
  (isWindows
    ? join(process.env.SystemRoot || 'C:\\Windows', 'System32')
    : '/mnt/c/Windows/System32');
// existe et se lit : le disque C: peut disparaître de WSL2 (« Input/output error »)
const canRead = (path) => {
  try {
    closeSync(openSync(path, 'r'));
    return true;
  } catch {
    return false;
  }
};
export const platform = {
  isWindows,
  isWsl,
  name: isWindows
    ? 'Windows natif'
    : isWsl
    ? `WSL2 (${process.env.WSL_DISTRO_NAME || 'distribution inconnue'})`
    : process.platform,
  // les outils Windows, depuis Windows comme depuis WSL
  hasWindowsTools: isWindows || (isWsl && canRead(join(SYSTEM32, 'tasklist.exe'))),
};
export const windowsTool = (name) => join(SYSTEM32, name);

export const readEnv = (path = join(ROOT, '.env')) => {
  if (!existsSync(path)) {
    return null;
  }
  const env = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const found = line.match(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/);
    if (found) {
      const value = found[2].trim();
      const quoted = value.match(/^(["'])(.*?)\1/);
      env[found[1]] = quoted ? quoted[2] : value.replace(/\s+#.*$/, '');
    }
  }
  return env;
};
// comme Compose : l'environnement du terminal passe avant .env
export const setting = (env, name, fallback = '') =>
  process.env[name] ?? env?.[name] ?? fallback;

const OPTIONAL = ['timing', 'extras', 'debug'];
export const PROFILES = ['core', ...OPTIONAL, 'full'];

export const resolveProfiles = (requested, env) => {
  const list = (value) => value.split(',').map((p) => p.trim()).filter(Boolean);
  if (requested) {
    const names = list(requested);
    return names.includes('full')
      ? OPTIONAL
      : OPTIONAL.filter((p) => names.includes(p));
  }
  const names = new Set(list(setting(env, 'COMPOSE_PROFILES')));
  const timing = setting(env, 'ENABLE_TIMING_ADVISOR').toLowerCase();
  if (timing === 'true') names.add('timing');
  if (timing === 'false') names.delete('timing');
  return OPTIONAL.filter((p) => names.has(p) || names.has('*'));
};

// Ports publiés par les profils actifs, lus sans Docker : il peut être éteint,
// et sa commande absente, au moment de chercher un conflit.
export const publishedPorts = (profiles, env) =>
  ['core', ...profiles].flatMap((profile) => {
    const text = readFileSync(join(ROOT, 'compose', `${profile}.yaml`), 'utf8');
    return [
      ...text.matchAll(/127\.0\.0\.1:(?:\$\{(\w+):-(\d+)\}|(\d+)):\d+/g),
    ].map(([, name, fallback, fixed]) => ({
      profile,
      name: name || null,
      port: Number(name ? setting(env, name) || fallback : fixed),
    }));
  });

export const compose = (args, { profiles = OPTIONAL, ...options } = {}) =>
  run('docker', ['compose', ...args], {
    cwd: ROOT,
    ...options,
    // « core » ne désigne aucun service : le socle démarre toujours
    env: { COMPOSE_PROFILES: ['core', ...profiles].join(','), ...options.env },
  });

export const containers = async (options = {}) => {
  const { code, stdout, stderr, timedOut } = await compose(
    ['ps', '-a', '--format', 'json'],
    options
  );
  if (code !== 0) {
    return { error: timedOut ? 'docker compose ps ne répond pas' : stderr.trim() };
  }
  return {
    list: stdout
      .split('\n')
      .filter(Boolean)
      .flatMap((p) => JSON.parse(p))
      .map((p) => ({
        service: p.Service,
        state: p.State,
        health: p.Health || '',
        exitCode: p.ExitCode,
      })),
  };
};

// 130, 137 et 143 : arrêté par un signal, donc par nous ou par Docker
export const hasCrashed = ({ state, exitCode }) =>
  state === 'dead' || (state === 'exited' && ![0, 130, 137, 143].includes(exitCode));

export const publicUrl = (env) => {
  const url = setting(env, 'FRONTEND_URL');
  return /^https?:\/\/[^\s"'<>]+$/.test(url) ? url : null;
};
export const localUrl = (env) =>
  `http://localhost:${setting(env, 'POSTIZ_PORT') || 4007}`;
export const timingUrl = (env) =>
  `http://localhost:${setting(env, 'TIMING_PORT') || 4010}`;
