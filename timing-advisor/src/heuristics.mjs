// Repères généraux, pour les réseaux sans référence communautaire chiffrée (tous
// sauf Instagram, voir benchmark.mjs). Ce ne sont PAS des mesures : l'API et
// l'interface les annoncent toujours comme « Repères généraux ».
//
// Fenêtres (heure locale du public) tirées des études publiques de 2026 :
//   - Iconosquare : Instagram et TikTok sam. 19-22 h, Facebook dim. 19-22 h,
//     YouTube jeu. 17-20 h, Pinterest lundi (aucune heure ne se distingue) ;
//     https://www.iconosquare.com/blog/best-time-to-post-on-social-media
//   - Sprout Social : mardi et mercredi 11-18 h, tous réseaux ;
//     https://sproutsocial.com/insights/best-times-to-post-on-social-media/
// Les études se contredisent en partie et ne couvrent pas Reddit : les écarts
// restent volontairement modestes.
import { normalize } from './benchmark.mjs';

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

// 7 jours (lundi d'abord) x 24 heures, à l'heure locale du public, de 0 à 100
export const heuristicWeek = (network) =>
  normalize(
    Array.from({ length: 7 }, (_, day) =>
      Array.from({ length: 24 }, (_, hour) => value(network, day, hour))
    )
  );
