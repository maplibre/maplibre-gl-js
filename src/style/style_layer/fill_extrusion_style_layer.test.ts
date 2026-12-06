import {describe, test, expect} from 'vitest';
import Point from '@mapbox/point-geometry';
import {FillExtrusionStyleLayer} from './fill_extrusion_style_layer.ts';
import {OverscaledTileID} from '../../tile/tile_id.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';
import {screenPointToMercatorCoordinateAtZ} from '../../camera/mercator_camera_math.ts';
import {createTestCamera} from '../../util/test/util.ts';

import type {EvaluationParameters} from '../evaluation_parameters.ts';
import type {VectorTileFeatureLike} from '@maplibre/vt-pbf';
import type {MercatorProjectedCamera} from '../../camera/projected_camera.ts';
import type {GetElevation} from '../../geo/world_types.ts';

describe('FillExtrusionStyleLayer.queryIntersectsFeature', () => {
    const height = 5000;
    const tileID = new OverscaledTileID(12, 0, 12, 2177, 1435);
    const unwrappedTileID = tileID.toUnwrapped();
    // A small polygon near the center of the tile (similar to issue #5778)
    const geometry = [[
        new Point(3900, 3900),
        new Point(4300, 3900),
        new Point(4300, 4300),
        new Point(3900, 4300),
        new Point(3900, 3900)
    ]];
    const {projectedCamera} = createTestCamera({
        minZoom: 0, maxZoom: 22, minPitch: 0, maxPitch: 85, renderWorldCopies: true,
        width: 1000, height: 1000, zoom: 11.7, center: [11.3488, 47.3425], pitch: 70
    });

    function createLayer(base = 0) {
        const layer = new FillExtrusionStyleLayer({
            id: 'extrusion',
            type: 'fill-extrusion',
            source: 'source',
            paint: {
                'fill-extrusion-height': height,
                'fill-extrusion-base': base
            }
        }, {});
        layer.recalculate({zoom: 11.7, zoomHistory: {}} as EvaluationParameters, []);
        return layer;
    }

    /** The screen point at which `tilePoint` at `elevation` is drawn. */
    function toScreen(tilePoint: Point, elevation: number): Point {
        const {point} = getCameraMath(projectedCamera).projectTileCoordinates(projectedCamera, tilePoint.x, tilePoint.y, unwrappedTileID, elevation);
        return new Point((point.x * 0.5 + 0.5) * projectedCamera.width, (-point.y * 0.5 + 0.5) * projectedCamera.height);
    }

    /** Maps a screen point onto the ground at `groundElevation`, as `TileManager.tilesIn` does with terrain. */
    function queryPointOnGround(screenPoint: Point, groundElevation: number): Point {
        const coordinate = screenPointToMercatorCoordinateAtZ(projectedCamera as MercatorProjectedCamera, screenPoint, groundElevation);
        return tileID.getTilePoint(coordinate);
    }

    function query(screenPoint: Point, groundElevation: number, getElevation?: GetElevation, base = 0) {
        return createLayer(base).queryIntersectsFeature({
            queryGeometry: [queryPointOnGround(screenPoint, groundElevation)],
            feature: {properties: {}} as VectorTileFeatureLike,
            featureState: {},
            geometry,
            zoom: 12,
            projectedCamera,
            pixelsToTileUnits: 1,
            unwrappedTileID,
            getElevation
        });
    }

    const topCenter = new Point(4100, 4100);

    test('hits the top of an extrusion without terrain', () => {
        expect(query(toScreen(topCenter, height), 0, undefined)).toBeTruthy();
    });

    test('misses next to an extrusion without terrain', () => {
        expect(query(toScreen(new Point(6000, 4100), 0), 0, undefined)).toBe(false);
    });

    test('hits the top of an extrusion raised by flat elevated terrain', () => {
        const terrainElevation = 1500;
        const getElevation: GetElevation = () => terrainElevation;
        expect(query(toScreen(topCenter, height + terrainElevation), terrainElevation, getElevation)).toBeTruthy();
    });

    test('hits the top of an extrusion on a mountain when background terrain is lower', () => {
        const mountainElevation = 1800;
        const valleyElevation = 600;
        // Polygon is at y = 3900..4300; points north of y = 3000 are in the valley behind it
        const getElevation: GetElevation = (_x, y) => (y > 3000 ? mountainElevation : valleyElevation);
        expect(query(toScreen(topCenter, height + mountainElevation), valleyElevation, getElevation)).toBeTruthy();
    });

    test('misses below the elevated base of an extrusion on terrain', () => {
        const terrainElevation = 1500;
        const getElevation: GetElevation = () => terrainElevation;
        // A point at sea level (elevation 0) is well below the elevated base (1500m)
        expect(query(toScreen(new Point(4100, 4300), 0), terrainElevation, getElevation, 100)).toBe(false);
    });

    test('misses above the top of an extrusion raised by terrain', () => {
        const terrainElevation = 1500;
        const getElevation: GetElevation = () => terrainElevation;
        expect(query(toScreen(topCenter, height + terrainElevation + 500), terrainElevation, getElevation)).toBe(false);
    });
});
