# Earth Creator

A 3D planet with working plate tectonics. It opens 250 million years ago and replays how Earth's continents really moved. You can take over at any moment: push plates, split continents, start mantle plumes, and zoom from orbit down to a single valley to see the land that results.

**Play:** https://fitzgerald21.github.io/earth-creator/

## Controls

| | |
|---|---|
| Turn the planet | Drag, or arrow keys / WASD |
| Zoom | Scroll, pinch, or `+` `-`. Double-click dives in |
| Tilt and rotate | Right-drag, Shift-drag, or two fingers. `Q` `E` rotate, `N` faces north |
| Play or pause | Space |
| Tools | `1` Look, `2` Push, `3` Split, `4` Weld, `5` Plume |
| Inspect a place | Click it in Look mode, then "Fly down here" |
| Rewind | Click an earlier point on the timeline |

**Worlds:** the real Earth from Pangaea (default), Earth today, a new supercontinent, or a random planet. **Views:** natural, plates, elevation, sea-floor age, crust thickness, temperature, rainfall. **Settings:** vertical exaggeration, sun height, sea level, global temperature, and draining the oceans.

URL options: `?world=history|today|super|random`, `&seed=123`, `&q=high|low`.

## What is simulated

- **Plates** are rigid caps of crust rotating on a sphere (393,000 cells, about 39 km each). In free play their motion comes from a torque balance: mantle drag, slab pull, trench resistance and collision resistance.
- **Sea floor** forms at ridges, then cools and sinks with age (GDH1). Old ocean floor subducts, digging trenches and feeding volcanic arcs.
- **Continents** are buoyant. When they collide, crust shortens and thickens, and isostasy decides how high it stands. Crust that gets too thick spreads or founders.
- **Climate** carries moisture on seasonal winds, with rain shadows and monsoons that strengthen as plateaus rise. It is fitted to rainfall at 46 stations.
- **Rivers** drain every cell, fill or evaporate lakes, cut valleys by the stream-power law and carry sediment to the deep sea. Sea level follows from a fixed volume of water.
- **Up close**, three nested windows (2.4 km, 300 m and 37 m cells) are eroded around the camera, so valleys, ridges and river networks are carved, not painted on.

## How accurate is it?

The replay uses published plate rotations and sea-floor data, so continents are where geologists think they were. The mountains, rivers and climate along the way are this model's own estimates.

- Heights are steered toward the surveyed present-day map over the last 60 Myr, and over the last 185 Myr for thin continental margins. On arrival at today the continental crust is replaced by the surveyed map. The match with today's map is therefore built in; it is not a prediction.
- After today, or once you interfere, everything follows the simplified physics above. Treat it as plausible, not as a forecast.
- Climate is coarse. Land rainfall averages close to the real figure, but individual places can be off by a factor of two or more. India and central Africa are too dry, for example, so the Congo is a fraction of its real size, and coastal Peru is too wet.
- Terrain finer than about 10 km is generated. The Alps are in the right place, but you will not find a particular real valley.
- Heights are exaggerated from far away, up to 10 times, and become true to scale as you approach. The current factor is shown beside the scale bar.

## Running and testing

There is no build step. Any static file server works:

```
npm start        # then open http://localhost:8000
npm test         # physics checks, about 20 seconds
```

To host it on GitHub Pages: Settings → Pages → Deploy from a branch → `main`, `/ (root)`. The app needs WebGL 2.

`tools/` holds the scripts that built `data/` and fitted the climate.

## Data credits

- Plate rotations, plate boundaries and past sea-floor ages: Müller et al. (2019), *Tectonics* 38; present-day sea-floor age: Cao et al. (2024). Both distributed with [GPlately](https://github.com/GPlates/gplately), CC BY 4.0. Resampled and simplified here.
- Present-day plate outlines: Bird (2003), *PB2002*, ODC-BY.
- Present-day plate velocities: NNR-MORVEL56, Argus et al. (2011).
- Elevation and bathymetry: [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen/Tilezen), which combine SRTM, GMTED2010, ETOPO1 and other sources. [Full attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
- Methods: Stein & Stein (1992) ocean depth, Braun & Willett (2013) river incision, Barnes et al. (2014) priority-flood, Scotese et al. (2021) past temperatures.
