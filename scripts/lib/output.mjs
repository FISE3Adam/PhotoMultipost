// Affichage horodaté, doublé dans .cache/logs/postiz-start.log. Tout passe par
// `mask` : aucune valeur secrète de .env n'atteint l'écran ni le fichier.
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  renameSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';

const COLORS = { OK: 32, INFO: 36, ATTENTE: 33, ALERTE: 33, ERREUR: 31 };
const colored = process.stdout.isTTY && !process.env.NO_COLOR;

let secrets = [];
let file = null;
let verbose = false;

// tout ce qui n'est pas une adresse publique ou un réglage ordinaire
const SECRET_NAME = /SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE|_KEY$|CLIENT_ID|APP_ID|SLACK_ID/i;

export const setSecrets = (...sources) => {
  secrets = sources
    .flatMap((env) => Object.entries(env))
    .filter(([name, value]) => SECRET_NAME.test(name) && value.length >= 6)
    .map(([, value]) => value)
    // les plus longs d'abord : l'un peut contenir l'autre
    .sort((a, b) => b.length - a.length);
};

export const mask = (text) =>
  secrets
    .reduce((all, secret) => all.replaceAll(secret, '***'), String(text))
    .replace(/\beyJ[\w-]{20,}(\.[\w-]+)*/g, '***')
    .replace(/\b(Bearer\s+)[\w.~+/-]{8,}=*/gi, '$1***')
    .replace(/(:\/\/[^\s:/@]+:)[^\s@/]+@/g, '$1***@')
    .replace(
      /\b([A-Z_]*(?:SECRET|TOKEN|PASSWORD)[A-Z_]*\s*[=:]\s*)(?!\*\*\*)["']?[^\s"',]{6,}/g,
      '$1***'
    );

export const openLog = (path) => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // le lancement précédent reste disponible pour comparer
  if (existsSync(path)) {
    renameSync(path, `${path}.1`);
  }
  file = openSync(path, 'w', 0o600);
};
export const closeLog = () => {
  if (file !== null) {
    closeSync(file);
    file = null;
  }
};
export const setVerbose = (value) => (verbose = value);

const time = () => new Date().toTimeString().slice(0, 8);
const plain = (text) => text.replace(/\u001b\[[0-9;]*m/g, '');
const write = (line, { screen = true } = {}) => {
  const safe = mask(line);
  if (file !== null) {
    writeSync(file, `${plain(safe)}\n`);
  }
  if (screen) {
    process.stdout.write(`${safe}\n`);
  }
};

export const createReporter = (step = '') => {
  const say = (status, message) =>
    write(
      `[${time()}] ${step ? `[${step}] ` : ''}${
        colored ? `\u001b[${COLORS[status]}m` : ''
      }${status.padEnd(7)}${colored ? '\u001b[0m' : ''} ${message}`
    );
  return {
    ok: (message) => say('OK', message),
    info: (message) => say('INFO', message),
    wait: (message) => say('ATTENTE', message),
    warn: (message) => say('ALERTE', message),
    error: (message) => say('ERREUR', message),
    // détail : toujours dans le fichier, à l'écran avec --verbose
    detail: (message) =>
      write(`[${time()}] ${step ? `[${step}] ` : ''}        ${message}`, {
        screen: verbose,
      }),
    raw: (message) => write(message),
  };
};

// Échec d'une étape : code de sortie et conseils à afficher.
export class StepError extends Error {
  constructor(code, message, hints = []) {
    super(message);
    this.code = code;
    this.hints = hints;
  }
}

export const EXIT = {
  usage: 2,
  environment: 10,
  port: 12,
  docker: 20,
  container: 30,
  timeout: 40,
  http: 50,
  interrupted: 130,
};
