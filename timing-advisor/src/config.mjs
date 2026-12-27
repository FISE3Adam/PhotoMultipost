// Réglages, tous lus dans l'environnement (voir .env.example à la racine).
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

export const config = {
  port: number('TIMING_PORT', 4010, 1),
  dataDir: process.env.TIMING_DATA_DIR || '/data',
  postizUrl: (process.env.TIMING_POSTIZ_URL || '').replace(/\/+$/, ''),
  defaultTz,
  // les publics visés en plus du fuseau par défaut, sans doublon
  targetTzs: [
    ...new Set(
      (process.env.TIMING_TARGET_TZS || '')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean)
        .map(timeZone)
    ),
  ].filter((p) => p !== defaultTz),
  syncIntervalMs: number('TIMING_SYNC_INTERVAL_MIN', 360, 15) * 60_000,
  refreshCooldownMs: number('TIMING_REFRESH_COOLDOWN_MIN', 15, 1) * 60_000,
};
