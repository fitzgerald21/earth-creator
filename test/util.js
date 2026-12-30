import fs from 'node:fs'; import zlib from 'node:zlib'; import { Grid } from '../src/sim/grid.js'; import * as W from '../src/sim/worlds.js';
export const grid = new Grid(256);
export const data = () => W.loadData(new URL('../data/', import.meta.url).pathname, async f => new Uint8Array(zlib.gunzipSync(fs.readFileSync(f))));
export const make = f => { const sim = new W.Simulation(grid); f(sim); return sim; };
export function stats({ tec, surf }) {
  let land = 0, h = 0, area = 0, cont = 0, vol = 0, bad = 0, max = -9; for (let c = 0; c < grid.n; c++) { const a = grid.area[c], z = surf.z[c] - surf.sea; area += a; if (!Number.isFinite(z + surf.P[c] + tec.T[c])) bad++; if (z > 0) { land += a; h += z * a; } if (tec.C[c] > .5) { cont += a; vol += a * tec.T[c]; } max = Math.max(max, z); }
  return { land: land / area, height: h / land, cont, vol, bad, max };
}
export const at = (sim, v) => grid.index(...v);
