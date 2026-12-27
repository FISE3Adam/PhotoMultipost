// Réglages, tous lus dans l'environnement (voir .env.example à la racine).
import { fileURLToPath } from 'node:url';
import { isTimeZone } from './time.mjs';

const number = (name, fallback, min) => {
  const value = Number(process.env[name] || fallback);
  if (!Number.isFinite(value) || value < min) {
    throw new Error(`${name} doit être un nombre >= ${min}`);
  }
  return value;
};

const timeZone = (value) => {
  if (!isTimeZone(value)) {
    throw new Error(`Fuseau horaire inconnu : ${value}`);
  }
  return value;
};

const defaultTz = timeZone(process.env.TIMING_DEFAULT_TZ || 'Europe/Paris');

// Les publics visés en plus du fuseau par défaut : « America/New_York », ou
// « America/New_York:0.3 » pour qu'il compte pour 0,3 fois le public principal
// dans la vue pondérée. Sans doublon.
export const parseTargets = (text, main) => {
  const targets = new Map();
  for (const item of text.split(',').map((p) => p.trim()).filter(Boolean)) {
    const [, tz, , weight = '0'] = item.match(/^(.+?)(:([\d.]+))?$/);
    if (!(Number(weight) >= 0 && Number(weight) <= 10)) {
      throw new Error(`Poids de ${tz} : nombre de 0 à 10 attendu`);
    }
    if (timeZone(tz) !== main) {
      targets.set(tz, Number(weight));
    }
  }
  return [...targets].map(([tz, weight]) => ({ tz, weight }));
};
const targets = parseTargets(process.env.TIMING_TARGET_TZS || '', defaultTz);

export const config = {
  port: number('TIMING_PORT', 4010, 1),
  dataDir: process.env.TIMING_DATA_DIR || '/data',
  postizUrl: (process.env.TIMING_POSTIZ_URL || '').replace(/\/+$/, ''),
  defaultTz,
  targets,
  // poids de la référence, en nombre de publications (voir score.mjs)
  priorPosts: number('TIMING_PRIOR_POSTS', 15, 1),
  benchmarkDir:
    process.env.TIMING_BENCHMARK_DIR || fileURLToPath(new URL('../data/benchmarks', import.meta.url)),
  syncIntervalMs: number('TIMING_SYNC_INTERVAL_MIN', 360, 15) * 60_000,
  refreshCooldownMs: number('TIMING_REFRESH_COOLDOWN_MIN', 15, 1) * 60_000,
};
