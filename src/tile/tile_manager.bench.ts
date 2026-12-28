// @vitest-environment jsdom
// The DEM terrain fixture builds a real painter over the null GL context, which needs a canvas.
import {test} from 'vitest';
import Point from '@mapbox/point-geometry';
import {OverscaledTileID} from './tile_id.ts';
import {createDEM, createDEMTerrain, createRasterDEMTileManager, createTestCamera} from '../util/test/util.ts';

test('tilesIn', async ({bench}) => {
    const queryGeometry = [new Point(640, 500)];
    const cameraOptions = {width: 1280, height: 800, zoom: 10, pitch: 45};
    const mercator = createTestCamera(cameraOptions, {projection: 'mercator'});
    const globe = createTestCamera(cameraOptions, {projection: 'globe'});
    const tileManager = createRasterDEMTileManager();
    tileManager.terrain = createDEMTerrain([new OverscaledTileID(0, 0, 0, 0, 0)], createDEM(() => 1500));

    await bench.compare(
        bench('point on terrain, mercator', () => {
            tileManager.tilesIn(queryGeometry, 1, false, mercator.projectedCamera, mercator.context.worldCoordinateHelper);
        }),
        bench('point on terrain, globe', () => {
            tileManager.tilesIn(queryGeometry, 1, false, globe.projectedCamera, globe.context.worldCoordinateHelper);
        }),
    );
});
