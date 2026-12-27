// Référence communautaire : un fichier JSON daté et sourcé par réseau, dans
// data/benchmarks/. Aucun appel à Instagram ni à un autre site : les chiffres
// ont été relevés à la main dans des études publiques, et décrivent le passé.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const FILES = { instagram: 'instagram-photo-community.json' };

const week = (value) =>
  Array.from({ length: 7 }, (_, day) => Array.from({ length: 24 }, (_, hour) => value(day, hour)));

// 0 = l'heure la plus faible de la semaine, 100 = la meilleure
export const normalize = (matrix) => {
  const all = matrix.flat();
  const min = Math.min(...all);
  const span = Math.max(...all) - min;
  return matrix.map((row) => row.map((p) => (span > 1e-9 ? Math.round(((p - min) / span) * 100) : 50)));
};

// L'indice, calculé à partir des études citées dans le fichier. Moyenne de deux
// lectures, à parts égales :
//  - l'étude qui publie une grille complète jour x heure (écart de chaque heure
//    avec la publication habituelle du même compte), chaque case ramenée vers
//    zéro quand elle repose sur peu de publications ;
//  - l'accord des études qui ne publient que des fenêtres : +1 si l'heure est
//    citée parmi les meilleures, -1 si elle ou son jour l'est parmi les pires.
// Une heure trop peu mesurée compte comme la plus faible : jamais recommandée
// faute de preuve.
const SHRINK = 2000; // publications ; environ (écart-type / écart entre heures)²
export const buildMatrix = (sources) => {
  const grid = sources.find((p) => p.grid)?.grid;
  const studies = sources.filter((p) => p.best);
  if (!grid || !studies.length) {
    throw new Error('il faut au moins une grille complète et une étude par fenêtres');
  }
  const lift = week((day, hour) => {
    const value = grid.lift[day][hour];
    const posts = grid.posts[day][hour];
    return value === null ? null : (value * posts) / (posts + SHRINK);
  });
  const known = lift.flat().filter((p) => p !== null);
  const min = Math.min(...known);
  const span = Math.max(...known) - min;

  const cited = (windows, day, hour) =>
    (windows || []).some(([days, from, to]) => days.includes(day) && hour >= from && hour < to);
  const agreement = (day, hour) =>
    studies.reduce(
      (sum, p) => sum + (cited(p.best, day, hour) ? 1 : 0) - (cited(p.worst, day, hour) ? 1 : 0),
      0
    ) / studies.length;

  return normalize(
    week((day, hour) => {
      const measured = lift[day][hour] === null ? 0 : (lift[day][hour] - min) / span;
      return (measured + (agreement(day, hour) + 1) / 2) / 2;
    })
  );
};

const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

export const checkBenchmark = (data) => {
  const need = (ok, message) => {
    if (!ok) {
      throw new Error(message);
    }
  };
  need(data?.schema === 1, 'champ « schema » : 1 attendu');
  need(typeof data.network === 'string' && data.network, 'champ « network » absent');
  need(isDate(data.revised), 'champ « revised » : date AAAA-MM-JJ attendue');
  need(typeof data.period === 'string' && data.period, 'champ « period » absent (période couverte par les données)');
  need(Array.isArray(data.sources) && data.sources.length > 0, 'au moins une source est obligatoire');
  for (const p of data.sources) {
    need(p.name && (p.url === null || /^https:\/\//.test(p.url)), 'chaque source : un nom, et une adresse https (ou null)');
  }
  need(data.matrices?.all, 'champ « matrices.all » absent');
  for (const [format, matrix] of Object.entries(data.matrices)) {
    need(
      matrix.length === 7 &&
        matrix.every((row) => row.length === 24 && row.every((p) => Number.isFinite(p) && p >= 0 && p <= 100)),
      `matrices.${format} : 7 jours (lundi d'abord) x 24 heures, valeurs de 0 à 100`
    );
  }
  return data;
};

// Relu quand le fichier change : une nouvelle édition s'applique sans
// redémarrage. Un fichier invalide laisse la dernière version valable.
export const openBenchmarks = (dir) => {
  const cache = new Map();
  return {
    get: (network) => {
      if (!Object.hasOwn(FILES, network)) {
        return null;
      }
      const known = cache.get(network);
      const path = join(dir, FILES[network]);
      let changed;
      try {
        changed = statSync(path).mtimeMs;
        if (known?.changed === changed) {
          return known.data;
        }
        const data = checkBenchmark(JSON.parse(readFileSync(path, 'utf8')));
        if (data.network !== network) {
          throw new Error(`réseau « ${data.network} » au lieu de « ${network} »`);
        }
        cache.set(network, { changed, data });
        return data;
      } catch (error) {
        if (!known || known.changed !== changed) {
          console.error(`Référence communautaire ${FILES[network]} ignorée : ${error.message}`);
        }
        cache.set(network, { changed, data: known?.data || null });
        return known?.data || null;
      }
    },
  };
};
