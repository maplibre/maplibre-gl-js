import {describe, test, expect, vi} from 'vitest';
import {FrameRenderContext} from './frame_render_context.ts';
import {mercatorWorldCoordinateHelper} from '../geo/mercator_coordinate.ts';
import {getCameraMath} from '../camera/camera_math_factory.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {createFrameRenderData, createPainter, createTestCamera} from '../util/test/util.ts';
import {MercatorProjection} from '../geo/projection/mercator_projection.ts';
import {FillStyleLayer} from '../style/style_layer/fill_style_layer.ts';
import {Tile} from '../tile/tile.ts';

import type {Bucket} from '../data/bucket.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {Terrain} from './terrain.ts';
import type {WebGL2Context} from '../webgl/context.ts';

describe('getProjectionDataForTile', () => {
    test('selects projection options for regular and terrain-texture draws', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512}, {projection: 'globe'});
        const frameRenderContext = new FrameRenderContext({projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, terrain: null, data: createFrameRenderData(), context: null, programCache: null, currentPass: 'offscreen', projection: null});

        const projectionData = frameRenderContext.getProjectionDataForTile(tileID);
        frameRenderContext.isRenderingToTexture = true;
        const textureProjectionData = frameRenderContext.getProjectionDataForTile(tileID, {aligned: true, applyTerrainMatrix: false});

        expect(projectionData).toEqual({
            ...getCameraMath(projectedCamera).getProjectionData(projectedCamera, {overscaledTileID: tileID, aligned: undefined, applyGlobeMatrix: true, applyTerrainMatrix: true}),
            uniformBufferKey: tileID.key,
        });
        expect(textureProjectionData).toEqual(getCameraMath(projectedCamera).getProjectionData(projectedCamera, {overscaledTileID: tileID, aligned: true, applyGlobeMatrix: false, applyTerrainMatrix: false}));
        expect(textureProjectionData.projectionTransition).not.toBe(projectionData.projectionTransition);
    });
});

describe('getTerrainDataForTile', () => {
    function mockTerrainData() {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const terrainData = {tile: null};
        const getTerrainData = vi.fn(() => terrainData);
        const terrain = {getTerrainData} as unknown as Terrain;

        return {tileID, terrainData, getTerrainData, terrain};
    }

    test('uses terrain data for regular Mercator draws', () => {
        const {tileID, terrainData, getTerrainData, terrain} = mockTerrainData();
        const frameRenderContext = new FrameRenderContext({projectedCamera: createTestCamera().projectedCamera, worldCoordinateHelper: mercatorWorldCoordinateHelper, terrain, data: createFrameRenderData(), context: null, programCache: null, currentPass: 'offscreen', projection: null});

        expect(frameRenderContext.getTerrainDataForTile(tileID)).toBe(terrainData);
        expect(getTerrainData).toHaveBeenCalledWith(tileID);
    });

    test('skips terrain data for Mercator render-to-texture draws', () => {
        const {tileID, getTerrainData, terrain} = mockTerrainData();
        const frameRenderContext = new FrameRenderContext({projectedCamera: createTestCamera().projectedCamera, worldCoordinateHelper: mercatorWorldCoordinateHelper, terrain, data: createFrameRenderData(), context: null, programCache: null, currentPass: 'offscreen', projection: null});
        frameRenderContext.isRenderingToTexture = true;

        expect(frameRenderContext.getTerrainDataForTile(tileID)).toBeNull();
        expect(getTerrainData).not.toHaveBeenCalled();
    });

    test('skips terrain data for globe render-to-texture draws', () => {
        const {tileID, getTerrainData, terrain} = mockTerrainData();
        const {projectedCamera, context} = createTestCamera({}, {projection: 'globe'});
        const frameRenderContext = new FrameRenderContext({projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, terrain, data: {...createFrameRenderData(), projectionTransition: 1, isRenderingGlobe: true}, context: null, programCache: null, currentPass: 'offscreen', projection: null});
        frameRenderContext.isRenderingToTexture = true;

        expect(frameRenderContext.getTerrainDataForTile(tileID)).toBeNull();
        expect(getTerrainData).not.toHaveBeenCalled();
    });
});

describe('renderTileClippingMasks', () => {
    test('keeps the masks it draws when the stencil IDs wrap around', () => {
        const painter = createPainter();
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512});
        const frameRenderContext = new FrameRenderContext({projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, terrain: null, data: createFrameRenderData(), context: painter.context, programCache: painter.programCache, currentPass: 'translucent', projection: new MercatorProjection()});
        const layerA = new FillStyleLayer({id: 'a-fill', type: 'fill', source: 'a'}, {});
        const layerB = new FillStyleLayer({id: 'b-fill', type: 'fill', source: 'b'}, {});
        const tilesA = Array.from({length: 200}, (_, x) => new OverscaledTileID(8, 0, 8, x, 0));
        const tilesB = Array.from({length: 100}, (_, x) => new OverscaledTileID(8, 0, 8, x, 1));

        frameRenderContext.renderTileClippingMasks(layerA, tilesA);
        frameRenderContext.renderTileClippingMasks(layerB, tilesB);
        frameRenderContext.renderTileClippingMasks(layerB, tilesB);

        const {gl} = painter.context as WebGL2Context;
        expect(gl.drawElements).toHaveBeenCalledTimes(300);
    });

    test('draws no masks for a layer without a bucket in any of its tiles', () => {
        const painter = createPainter();
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512});
        const frameRenderContext = new FrameRenderContext({projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, terrain: null, data: createFrameRenderData(), context: painter.context, programCache: painter.programCache, currentPass: 'translucent', projection: new MercatorProjection()});
        const emptyLayer = new FillStyleLayer({id: 'empty', type: 'fill', source: 'a'}, {});
        const filledLayer = new FillStyleLayer({id: 'filled', type: 'fill', source: 'a'}, {});
        const tileIDs = [new OverscaledTileID(1, 0, 1, 0, 0), new OverscaledTileID(1, 0, 1, 1, 0)];
        const tileWithBucket = new Tile(tileIDs[1], 512);
        tileWithBucket.buckets = {filled: {} as Bucket};
        const tiles: Record<string, Tile> = {[tileIDs[0].key]: new Tile(tileIDs[0], 512), [tileIDs[1].key]: tileWithBucket};
        const tileManager = {getTile: (tileID: OverscaledTileID) => tiles[tileID.key]} as TileManager;
        const {gl} = painter.context as WebGL2Context;

        frameRenderContext.renderTileClippingMasks(emptyLayer, tileIDs, tileManager);
        expect(gl.drawElements).not.toHaveBeenCalled();

        frameRenderContext.renderTileClippingMasks(filledLayer, tileIDs, tileManager);
        expect(gl.drawElements).toHaveBeenCalledTimes(2);
    });
});
