// Heure locale d'un instant dans un fuseau, sans dépendance. Jour 0 = lundi.
const HOUR = 3_600_000;
const DAYS = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
const formatters = new Map();

export const isTimeZone = (tz) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const localParts = (timestamp, tz) => {
  let format = formatters.get(tz);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(tz, format);
  }
  const parts = {};
  for (const { type, value } of format.formatToParts(timestamp)) {
    parts[type] = value;
  }
  return {
    day: DAYS[parts.weekday],
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
};

const dates = new Map();
// date locale, « 2027-01-01 »
export const localDate = (timestamp, tz) => {
  if (!dates.has(tz)) {
    dates.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, dateStyle: 'short' }));
  }
  return dates.get(tz).format(timestamp);
};

// Début de l'heure locale en cours. Passe par les minutes locales : certains
// fuseaux sont décalés d'une demi-heure.
export const startOfHour = (timestamp, tz) => {
  const { minute, second } = localParts(timestamp, tz);
  return (
    Math.floor(timestamp / 1000) * 1000 - (minute * 60 + second) * 1000
  );
};

// Les heures à venir, une par une. On avance en temps réel, donc une heure
// sautée ou répétée au changement d'heure ne décale rien.
export function* hoursFrom(timestamp, tz, count) {
  const start = startOfHour(timestamp, tz);
  for (let i = 0; i < count; i++) {
    const at = start + i * HOUR;
    const { day, hour } = localParts(at, tz);
    yield { at, end: at + HOUR, slot: day * 24 + hour };
  }
}
