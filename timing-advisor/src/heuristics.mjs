// Repères généraux, utilisés tant que l'historique d'un compte est trop court.
// Ce ne sont PAS des mesures du compte : l'API et l'interface les annoncent
// toujours comme « Heuristique initiale ».
//
// Fenêtres (heure locale du public) tirées des études publiques de 2026 :
//   - Iconosquare : Instagram et TikTok sam. 19-22 h, Facebook dim. 19-22 h,
//     YouTube jeu. 17-20 h, Pinterest lundi (aucune heure ne se distingue) ;
//     https://www.iconosquare.com/blog/best-time-to-post-on-social-media
//   - Sprout Social : mardi et mercredi 11-18 h, tous réseaux ;
//     https://sproutsocial.com/insights/best-times-to-post-on-social-media/
// Les études se contredisent en partie et ne couvrent pas Reddit : les écarts
// restent volontairement modestes.
import { localParts } from './time.mjs';

// courbe d'une journée ordinaire : creux la nuit, midi, puis soirée
const DAY = [
  12, 8, 5, 5, 6, 10, 20, 32, 40, 44, 47, 52, 55, 53, 50, 50, 52, 56, 60, 63,
  63, 57, 42, 25,
];
const [MON, TUE, WED, THU, , SAT, SUN] = [0, 1, 2, 3, 4, 5, 6];

// [jours, première heure, dernière heure exclue, bonus]
const SPROUT = [[TUE, WED], 11, 18, 10];
const WINDOWS = {
  instagram: [SPROUT, [[SAT], 19, 22, 25]],
  facebook: [SPROUT, [[SUN], 19, 22, 25]],
  tiktok: [SPROUT, [[SAT], 19, 22, 25]],
  youtube: [SPROUT, [[THU], 17, 20, 25]],
  pinterest: [SPROUT, [[MON], 8, 23, 12]],
};

const value = (network, day, hour) =>
  (WINDOWS[network] || [SPROUT])
    .filter(([days, from, to]) => days.includes(day) && hour >= from && hour < to)
    .reduce((sum, [, , , bonus]) => sum + bonus, DAY[hour]);

// Les 168 créneaux de la semaine dans le fuseau d'affichage, pour un public qui
// vit dans `audienceTz`. `now` fixe le décalage entre les deux fuseaux.
export const heuristicMatrix = (network, tz, audienceTz, now) => {
  const matrix = new Array(168);
  for (let i = 0; i < 168; i++) {
    const at = now + i * 3_600_000;
    const shown = localParts(at, tz);
    const theirs = localParts(at, audienceTz);
    matrix[shown.day * 24 + shown.hour] = value(network, theirs.day, theirs.hour);
  }
  // l'heure sautée au passage à l'heure d'été
  for (let i = 0; i < 168; i++) {
    matrix[i] ??= matrix[(i + 167) % 168];
  }
  return matrix;
};
