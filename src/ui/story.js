// Geological time scale (ICS 2023 ages and chart colours) and the captions of the real-Earth replay.
export const PERIODS = [[251.9, 'Triassic', '#8a3a9c'], [201.4, 'Jurassic', '#34b2c9'], [145, 'Cretaceous', '#7fc64e'], [66, 'Paleogene', '#fd9a52'], [23.03, 'Neogene', '#ffe619'], [2.58, 'Quaternary', '#f9f97f']];
const EPOCHS = [[251.9, 'Early Triassic'], [247.2, 'Middle Triassic'], [237, 'Late Triassic'], [201.4, 'Early Jurassic'], [174.7, 'Middle Jurassic'], [161.5, 'Late Jurassic'], [145, 'Early Cretaceous'], [100.5, 'Late Cretaceous'], [66, 'Paleocene'], [56, 'Eocene'], [33.9, 'Oligocene'], [23.03, 'Miocene'], [5.33, 'Pliocene'], [2.58, 'Pleistocene']];
export const epoch = ma => { let n = EPOCHS[0][1]; for (const [a, s] of EPOCHS) if (ma <= a) n = s; return n; };
export const STORY = [
  [250, 'Pangaea. Nearly all land is one continent, wrapped around the Tethys Ocean.'], [232, 'The first dinosaurs appear on a supercontinent they can walk across.'], [203, 'Lava floods the seam between Africa and North America. Pangaea starts to tear.'],
  [180, 'The central Atlantic opens as North America pulls away from Africa.'], [160, 'Gondwana breaks up: Africa and South America part from Antarctica, India and Australia.'], [134, 'The South Atlantic unzips from the south, over the Tristan plume.'],
  [112, 'Young, buoyant sea floor lifts the oceans, and shallow seas spread over the continents.'], [90, 'India leaves Madagascar and races north at up to 15 cm a year.'], [67, 'Deccan lavas pour over India. An asteroid ends the age of dinosaurs.'],
  [56, 'Greenland parts from Norway above the Iceland plume.'], [49, 'India drives into Asia. The Himalaya and Tibet begin to rise.'], [34, 'Antarctica stands alone at the pole and freezes over.'], [24, 'Arabia tears away from Africa along the Red Sea. The Andes and Tibet keep climbing.'], [6, 'The Americas are about to join at Panama.']
];
export const VIEWS = [
  ['Natural', null], ['Plates', { lines: [['#ffbd38', 'Spreading ridge'], ['#ff4d3d', 'Subduction, teeth on the upper plate'], ['#ed5ccc', 'Collision'], ['#9ed6eb', 'Transform fault']] }],
  ['Elevation', { css: 'linear-gradient(90deg,#0b1a3c,#3a6fa8 42%,#b5dee0 49%,#5a8f61 51%,#c3a873 72%,#fff)', a: '−6.5 km', b: '+6.5 km' }], ['Sea-floor age', { css: 'linear-gradient(90deg,#dc4539,#eeae45,#e7dd84,#59b8b0,#4459ae)', a: 'New', b: '180 Myr' }],
  ['Crust thickness', { css: 'linear-gradient(90deg,#303062,#6159ac,#bf62a3,#f1a662,#fdf1b4)', a: '0 km', b: '70 km' }], ['Temperature', { css: 'linear-gradient(90deg,#9e76bf,#5a91cf,#c4dcd4,#f3ce75,#d44f50)', a: '−35 °C', b: '30 °C' }], ['Rainfall', { css: 'linear-gradient(90deg,#c4a675,#dccd9d,#a2c89a,#46adbf,#4159b8)', a: 'Dry', b: '3.6 m a year' }]
];
export const WORLDS = [['history', 'Real Earth, from Pangaea', '250 million years of reconstructed plate motions. Interrupt it whenever you like.'], ['today', 'Earth today', 'Start from the present map and measured plate velocities.'], ['super', 'New supercontinent', 'One huge landmass, just starting to break apart.'], ['random', 'Random planet', 'Scattered continents on a planet nobody has seen.']];
export const RATES = [[.01, '10,000 yr/s'], [.1, '100,000 yr/s'], [.5, '500,000 yr/s'], [1, '1 Myr/s'], [3, '3 Myr/s'], [1000, 'As fast as it goes']];
export function biome(T, P, h) {
  const pet = .0589 * Math.max(1.5, Math.min(30, T)), a = P / pet; if (T < -14) return 'Ice sheet'; if (T < -10) return 'Snowfields and bare rock'; if (T < -6) return h > 1.5 ? 'Alpine tundra' : 'Tundra'; if (a < .15) return T > 14 ? 'Desert' : 'Cold desert'; if (a < .4) return T > 18 ? 'Dry savanna' : 'Steppe';
  if (a < .75) return T > 20 ? 'Savanna' : 'Grassland and open woodland'; if (T < 6) return 'Boreal forest'; if (T < 17) return a > 1.8 ? 'Temperate rainforest' : 'Temperate forest'; return a > 1.35 ? 'Tropical rainforest' : 'Tropical seasonal forest';
}
