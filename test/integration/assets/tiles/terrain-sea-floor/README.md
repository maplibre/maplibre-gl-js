# Sea floor beyond the tile under the center

Opaque 256 × 256 Mapbox terrain-RGB tiles, served as `{z}/{y}.png` so that every tile of a row shares one file. Each tile holds a single elevation. Row 511 at zoom 10 is 0 m, the coast. Every row north of it is -4,000 m, and so is every tile at zooms 6 to 9 that covers part of that sea floor. For an elevation h, write the value v = (h + 10000) × 10 as R = floor(v / 65536), G = floor(v / 256) % 256, B = v % 256, A = 255 with pngjs `PNG.sync.write`.

The render fixture centres the camera 3 km south of the coast, at zoom 12.5 and pitch 80°, looking north. The tile under the center is at 0 m, while most of the terrain in view is 4,000 m below it.
