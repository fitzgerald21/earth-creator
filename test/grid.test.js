import test from 'node:test'; import assert from 'node:assert/strict'; import { grid } from './util.js'; import { ll2v, v2ll } from '../src/sim/grid.js';
test('cells cover the sphere once and neighbours are mutual', () => {
  let a = 0; for (let c = 0; c < grid.n; c++) { a += grid.area[c]; const o = 3 * c; if (c % 7 === 0) assert.equal(grid.index(grid.pos[o], grid.pos[o + 1], grid.pos[o + 2]), c); }
  assert.ok(Math.abs(a / (4 * Math.PI * 6371 ** 2) - 1) < 1e-3); for (let c = 0; c < grid.n; c += 11) for (let k = 0; k < 4; k++) { const d = grid.nb[c * 8 + k]; assert.ok([0, 1, 2, 3].some(j => grid.nb[d * 8 + j] === c)); }
});
test('latitude and longitude survive a round trip', () => { for (const [a, o] of [[0, 0], [45, 90], [-33, -70], [80, 179]]) { const [x, y] = v2ll(...ll2v(a, o)); assert.ok(Math.abs(x - a) < 1e-4 && Math.abs(y - o) < 1e-4); } });
