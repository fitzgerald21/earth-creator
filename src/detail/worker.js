// Landscape worker: erodes the ground under the camera, one window at a time.
import { Landscape } from './landscape.js';
const L = new Landscape(768);
onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'init') {
      const im = await createImageBitmap(await (await fetch(m.url)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }), c = new OffscreenCanvas(im.width, im.height), x = c.getContext('2d'); x.drawImage(im, 0, 0);
      const p = x.getImageData(0, 0, im.width, im.height).data, d = new Float32Array(im.width * im.height); for (let i = 0; i < d.length; i++) { const e = (p[i * 4] - 128) / 127; d[i] = 4 * e * Math.abs(e); } L.img = { w: im.width, h: im.height, d };
    } else if (m.type === 'state') L.setState(m.state);
    else if (m.type === 'job') {
      const t0 = performance.now(), r = L.run(m.job), n = L.n, hgt = new Float32Array(n * n * 2); for (let i = 0; i < n * n; i++) { hgt[2 * i] = r.height[i]; hgt[2 * i + 1] = r.water[i]; }
      postMessage({ type: 'win', job: m.job, n, half: r.half, hgt, aux: r.aux, ms: performance.now() - t0 }, [hgt.buffer, r.aux.buffer]);
    }
  } catch (e) { postMessage({ type: 'error', job: m.job, message: e.message + '\n' + e.stack }); }
};
