// Signal temporel : jours fériés et périodes de congés, calculés sur place, sans
// aucun appel. Connu pour la France métropolitaine seulement ; ailleurs, rien
// n'est supposé.
//
// La règle est une convention, pas une mesure : un jour férié en semaine se lit
// comme un dimanche, et un jour ouvré d'une période de congés à mi-chemin.
import { localDate } from './time.mjs';

const CALENDARS = { 'Europe/Paris': 'FR' };
export const calendarOf = (tz) => CALENDARS[tz] || null;

const FIXED = new Set(['01-01', '05-01', '05-08', '07-14', '08-15', '11-01', '11-11', '12-25']);

// Lundi de Pâques, Ascension, lundi de Pentecôte (algorithme de Meeus)
const movable = (year) => {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return [1, 39, 50].map((p) => new Date(Date.UTC(year, month - 1, day + p)).toISOString().slice(0, 10));
};

export const isHoliday = (date) =>
  FIXED.has(date.slice(5)) || movable(Number(date.slice(0, 4))).includes(date);

// août, et du 24 décembre au 1er janvier
const isSeason = (date) => {
  const day = date.slice(5);
  return day.startsWith('08-') || day >= '12-24' || day === '01-01';
};

// Part du dimanche dans le profil d'un jour ouvré : { share, event }
export const calendarEffect = (at, day, tz) => {
  if (day >= 5 || !calendarOf(tz)) {
    return { share: 0, event: null };
  }
  const date = localDate(at, tz);
  return isHoliday(date)
    ? { share: 1, event: 'holiday' }
    : isSeason(date)
    ? { share: 0.5, event: 'season' }
    : { share: 0, event: null };
};
