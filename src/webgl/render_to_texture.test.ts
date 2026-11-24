import {beforeEach, describe, test, expect, vi} from 'vitest';
import {RenderToTexture} from './render_to_texture.ts';
import {RTTFingerprint} from './rtt_fingerprint.ts';
import {FrameRenderContext} from '../render/frame_render_context.ts';
import {Context} from '../webgl/context.ts';
import {Terrain} from '../render/terrain.ts';
import {Tile} from '../tile/tile.ts';
import {FillStyleLayer} from '../style/style_layer/fill_style_layer.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {createNullGL} from '../util/test/null_gl.ts';
import {createFrameRenderData, createRasterDEMTileManager, createTestCamera} from '../util/test/util.ts';
import {createMapStore} from '../store/map_state.ts';

import type {Style} from '../style/style.ts';
import type {Map} from '../ui/map.ts';
import type {RasterStyleLayer} from '../style/style_layer/raster_style_layer.ts';
import type {HillshadeStyleLayer} from '../style/style_layer/hillshade_style_layer.ts';
import type {BackgroundStyleLayer} from '../style/style_layer/background_style_layer.ts';
import type {SymbolStyleLayer} from '../style/style_layer/symbol_style_layer.ts';
import type {LineStyleLayer} from '../style/style_layer/line_style_layer.ts';
import type {FillExtrusionStyleLayer} from '../style/style_layer/fill_extrusion_style_layer.ts';
import type {Painter, RTTObject} from '../render/painter.ts';
import type {ProgramCache} from './program_cache.ts';
import type {Bucket} from '../data/bucket.ts';

describe('render to texture', () => {
    const gl = createNullGL();
    const backgroundLayer = {
        id: 'maine-background',
        type: 'background',
        source: 'maine',
        isHidden: () => false
    } as any as BackgroundStyleLayer;
    const fillLayer = {
        id: 'maine-fill',
        type: 'fill',
        source: 'maine',
        isHidden: () => false
    } as any as FillStyleLayer;
    const rasterLayer = {
        id: 'maine-raster',
        type: 'raster',
        source: 'maine',
        isHidden: () => false
    } as any as RasterStyleLayer;
    const hillshadeLayer = {
        id: 'maine-hillshade',
        type: 'line',
        source: 'maine',
        isHidden: () => false
    } as any as HillshadeStyleLayer;
    const lineLayer = {
        id: 'maine-line',
        type: 'line',
        source: 'maine',
        isHidden: () => false
    } as any as LineStyleLayer;
    const symbolLayer = {
        id: 'maine-symbol',
        type: 'symbol',
        source: 'maine',
        layout: {
            'text-field': 'maine',
            'symbol-placement': 'line'
        },
        isHidden: () => false
    } as any as SymbolStyleLayer;
    const overlayFillLayer = new FillStyleLayer({id: 'overlay-fill', type: 'fill', source: 'overlay'}, {});

    const draw = vi.fn();
    const programCache = {getProgram: () => ({draw})} as any as ProgramCache;
    function createMockRTTObject(size: number) {
        return {
            texture: {texture: gl.createTexture(), bind: vi.fn(), generateMipmap: vi.fn()},
            size
        };
    }
    const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 10});
    const painter = {
        context: new Context(gl),
        renderLayer: vi.fn(),
        acquireRTT: (size: number) => createMockRTTObject(size),
        bindRTT: vi.fn(),
        releaseRTT: vi.fn(),
        drawFunctions: {
            terrainDepth: vi.fn(),
        }
    } as any as Painter;
    const map = {painter} as Map;

    const tile = new Tile(new OverscaledTileID(3, 0, 2, 1, 2), 512);
    const tileManager = createRasterDEMTileManager();
    vi.spyOn(tileManager, 'getTileByID').mockReturnValue(tile);
    vi.spyOn(tileManager, 'getVisibleCoordinates').mockReturnValue([tile.tileID]);

    let overlayTiles: Record<string, Tile> = {};
    const style = {
        tileManagers: {
            'maine': {
                getVisibleCoordinates: () => [tile.tileID],
                getSource: () => ({}),
                getState: vi.fn().mockReturnValue({revision: 0}),
                getTile: (tileID: OverscaledTileID) => new Tile(tileID, 512)
            },
            'overlay': {
                getVisibleCoordinates: () => [tile.tileID],
                getSource: () => ({}),
                getState: () => ({revision: 0}),
                getTile: (tileID: OverscaledTileID) => overlayTiles[tileID.key] ?? new Tile(tileID, 512)
            }
        },
        _order: ['maine-fill', 'maine-symbol'],
        _layers: {
            'maine-background': backgroundLayer,
            'maine-fill': fillLayer,
            'maine-raster': rasterLayer,
            'maine-hillshade': hillshadeLayer,
            'maine-line': lineLayer,
            'maine-symbol': symbolLayer,
            'overlay-fill': overlayFillLayer
        },
        projection: {
            transitionState: 0,
        }
    } as any as Style;
    map.style = style;
    style.map = map;

    const terrain = new Terrain(painter, tileManager, {source: 'dem'}, createMapStore());
    vi.spyOn(terrain.tileManager, 'getRenderableTiles').mockReturnValue([tile]);
    vi.spyOn(terrain.tileManager, 'getTerrainCoords').mockReturnValue({[tile.tileID.key]: tile.tileID});
    map.terrain = terrain;

    const rtt = new RenderToTexture(painter, terrain);
    rtt.prepareForRender(style, 0, false);
    painter.renderToTexture = rtt;

    beforeEach(() => {
        draw.mockClear();
        tile.rttObjects.length = 0;
        overlayTiles = {};
        style._order = ['maine-fill', 'maine-symbol'];
        rtt._lastPrepareZoom = 0;
        vi.spyOn(terrain.tileManager, 'getRenderableTiles').mockReturnValue([tile]);
        vi.spyOn(terrain.tileManager, 'getTerrainCoords').mockReturnValue({[tile.tileID.key]: tile.tileID});
    });

    function createFrameRenderContext(): FrameRenderContext {
        const frameRenderContext = new FrameRenderContext({projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, terrain, data: createFrameRenderData(), context: painter.context, programCache, currentPass: 'offscreen', projection: null});
        vi.spyOn(frameRenderContext, 'renderTileClippingMasks').mockImplementation(() => {});
        return frameRenderContext;
    }

    function markRendered(renderedTile: Tile, obj: RTTObject, fingerprint: RTTFingerprint) {
        obj.fingerprint = fingerprint;
        renderedTile.rttObjects[0] = obj;
    }

    test('should call painter with overlay tiles for terrain tile', () => {
        const renderLayerSpy = vi.spyOn(painter, 'renderLayer');
        rtt.prepareForRender(style, 0, false);

        const frameRenderContext = createFrameRenderContext();
        for (const layerId of style._order) {
            const layer = style._layers[layerId];
            rtt.renderLayer(layer, style, frameRenderContext);
        }

        expect(renderLayerSpy).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            expect.objectContaining({id: 'maine-fill'}),
            [tile.tileID],
            expect.anything()
        );
    });

    test('should clear tile cache when overlaid tiles change and return rtt object to painter pool', () => {
        rtt.prepareForRender(style, 0, false);

        const obj = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 0, 'maine-fill')} as unknown as RTTObject;
        tile.rttObjects[0] = obj;

        const otherTileID = new OverscaledTileID(3, 0, 2, 2, 2);
        (vi.mocked(terrain.tileManager.getTerrainCoords)).mockReturnValueOnce({[tile.tileID.key]: otherTileID});
        (vi.mocked(painter.releaseRTT)).mockClear();

        rtt.prepareForRender(style, 0, false);

        expect(tile.getRTT(0)).toBeUndefined();
        expect(painter.releaseRTT).toHaveBeenCalledWith(obj);
    });

    test('should not clear tile cache if state remains same', () => {
        rtt.prepareForRender(style, 0, false);
        tile.rttObjects[0] = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 0, 'maine-fill')} as unknown as RTTObject;

        rtt.prepareForRender(style, 0, false);

        expect(tile.getRTT(0)).toBeTruthy();
    });

    test('should render text after a line by not adding the text to the stack', () => {
        style._order = ['maine-fill', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false);
        const frameRenderContext = createFrameRenderContext();
        expect(rtt._renderableLayerIds).toStrictEqual(['maine-fill', 'maine-symbol']);
        expect(rtt.renderLayer(fillLayer, style, frameRenderContext)).toBeTruthy();
        expect(rtt.renderLayer(symbolLayer, style, frameRenderContext)).toBeFalsy();
        expect(draw).toHaveBeenCalledTimes(1);
    });

    test('render symbol between rtt layers', () => {
        style._order = ['maine-background', 'maine-fill', 'maine-raster', 'maine-hillshade', 'maine-symbol', 'maine-line', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false);
        const frameRenderContext = createFrameRenderContext();
        expect(rtt._renderableLayerIds).toStrictEqual(['maine-background', 'maine-fill', 'maine-raster', 'maine-hillshade', 'maine-symbol', 'maine-line', 'maine-symbol']);
        expect(rtt.renderLayer(backgroundLayer, style, frameRenderContext)).toBeTruthy();
        expect(rtt.renderLayer(fillLayer, style, frameRenderContext)).toBeTruthy();
        expect(rtt.renderLayer(rasterLayer, style, frameRenderContext)).toBeTruthy();
        expect(rtt.renderLayer(hillshadeLayer, style, frameRenderContext)).toBeTruthy();
        expect(rtt.renderLayer(symbolLayer, style, frameRenderContext)).toBeFalsy();
        expect(rtt.renderLayer(lineLayer, style, frameRenderContext)).toBeTruthy();
        expect(rtt.renderLayer(symbolLayer, style, frameRenderContext)).toBeFalsy();
        expect(draw).toHaveBeenCalledTimes(2);
    });

    test('render more symbols between rtt layers', () => {
        style._order = ['maine-background', 'maine-symbol', 'maine-hillshade', 'maine-symbol', 'maine-line', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false);
        const frameRenderContext = createFrameRenderContext();
        expect(rtt._renderableLayerIds).toStrictEqual(['maine-background', 'maine-symbol', 'maine-hillshade', 'maine-symbol', 'maine-line', 'maine-symbol']);
        expect(rtt.renderLayer(backgroundLayer, style, frameRenderContext)).toBeTruthy();
        expect(rtt.renderLayer(symbolLayer, style, frameRenderContext)).toBeFalsy();
        expect(rtt.renderLayer(hillshadeLayer, style, frameRenderContext)).toBeTruthy();
        expect(rtt.renderLayer(symbolLayer, style, frameRenderContext)).toBeFalsy();
        expect(rtt.renderLayer(lineLayer, style, frameRenderContext)).toBeTruthy();
        expect(rtt.renderLayer(symbolLayer, style, frameRenderContext)).toBeFalsy();
        expect(draw).toHaveBeenCalledTimes(3);
    });

    test('gives a stack above a symbol layer a texture only on tiles it draws into', () => {
        const drawnTile = new Tile(new OverscaledTileID(3, 0, 2, 2, 2), 512);
        const overlayTile = new Tile(drawnTile.tileID, 512);
        overlayTile.buckets[overlayFillLayer.id] = {} as Bucket;
        overlayTiles[drawnTile.tileID.key] = overlayTile;
        vi.spyOn(terrain.tileManager, 'getRenderableTiles').mockReturnValue([tile, drawnTile]);
        (vi.mocked(terrain.tileManager.getTerrainCoords)).mockReturnValue({[tile.tileID.key]: tile.tileID, [drawnTile.tileID.key]: drawnTile.tileID});
        style._order = ['maine-fill', 'maine-symbol', 'overlay-fill'];
        rtt.prepareForRender(style, 0, false);
        const frameRenderContext = createFrameRenderContext();

        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);
        rtt.renderLayer(overlayFillLayer, style, frameRenderContext);

        expect(tile.getRTT(1)).toBeUndefined();
        expect(drawnTile.getRTT(1)).toBeDefined();
        expect(draw).toHaveBeenCalledTimes(3);
    });

    test('keeps the textures of a tile with a skipped stack while the zoom changes', () => {
        style._order = ['maine-fill', 'maine-symbol', 'overlay-fill'];
        rtt.prepareForRender(style, 10, false);
        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);
        rtt.renderLayer(overlayFillLayer, style, frameRenderContext);
        const texture = tile.getRTT(0);

        rtt.prepareForRender(style, 10.5, true);

        expect(tile.getRTT(0)).toBe(texture);
        expect(rtt.needsFollowUpFrame).toBe(true);
    });

    test('releases the texture of a stack the layers no longer form', () => {
        style._order = ['maine-fill', 'maine-symbol'];
        tile.rttObjects[0] = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 10, 'maine-fill')} as unknown as RTTObject;
        tile.rttObjects[2] = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 10, 'maine-line')} as unknown as RTTObject;

        rtt.prepareForRender(style, 10.5, false);
        expect(tile.getRTT(2)).toBeDefined();
        expect(rtt.needsFollowUpFrame).toBe(true);

        rtt.prepareForRender(style, 10.5, false);
        expect(tile.getRTT(2)).toBeUndefined();
        expect(rtt.needsFollowUpFrame).toBe(false);
    });

    test('should clear tile cache on source state update', () => {
        const state = {revision: 0};
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue(state as any);

        tile.rttObjects[0] = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 0, 'maine-fill')} as unknown as RTTObject;

        rtt.prepareForRender(style, 0, false);
        expect(tile.getRTT(0)).toBeTruthy();

        state.revision = 1;
        rtt.prepareForRender(style, 0, false);
        expect(tile.getRTT(0)).toBeUndefined();
    });

    test('cache miss acquires an rtt object from the painter and stores it on the tile', () => {
        style._order = ['maine-fill', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false);

        const acquireSpy = vi.spyOn(painter, 'acquireRTT');
        acquireSpy.mockClear();

        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);

        expect(acquireSpy).toHaveBeenCalledWith(rtt.rttSize);
        expect(tile.getRTT(0)).toBeTruthy();
        expect(tile.getRTT(0).size).toBe(rtt.rttSize);
    });

    test('rebuilds the texture mip chain once the stack has been rendered into it', () => {
        style._order = ['maine-fill', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false);

        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);

        expect(tile.getRTT(0).texture.generateMipmap).toHaveBeenCalledTimes(1);
    });

    test('terrain samples the texture with trilinear filtering', () => {
        style._order = ['maine-fill', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false);

        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);

        expect(tile.getRTT(0).texture.bind).toHaveBeenCalledWith(gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_LINEAR);
    });

    test('cache hit reuses cached RTT and skips acquireRTT', () => {
        style._order = ['maine-fill', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false);

        const cached = createMockRTTObject(rtt.rttSize) as unknown as RTTObject;
        tile.rttObjects[0] = cached;

        const acquireSpy = vi.spyOn(painter, 'acquireRTT');
        acquireSpy.mockClear();

        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);

        expect(acquireSpy).not.toHaveBeenCalled();
        expect(tile.getRTT(0)).toBe(cached);
    });

    test('renderLayer records the fingerprint including the render zoom', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        style._order = ['maine-fill', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false);

        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);

        expect(new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 0, 'maine-fill').difference(tile.getRTT(0).fingerprint)).toBe('none');
    });

    test('re-renders a texture rendered at another zoom once the zoom settles', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        const obj = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 10, 'maine-fill')} as unknown as RTTObject;
        tile.rttObjects[0] = obj;

        rtt.prepareForRender(style, 11, false);
        // the zoom is still changing: keep the texture, but ask for the settling frame
        expect(tile.getRTT(0)).toBe(obj);
        expect(rtt.needsFollowUpFrame).toBe(true);

        rtt.prepareForRender(style, 11, false);
        // the zoom has settled: release, so this frame re-renders at the on-screen zoom
        expect(tile.getRTT(0)).toBeUndefined();
        expect(rtt.needsFollowUpFrame).toBe(false);
    });

    test('re-renders only the stack rendered at another zoom when two stacks share a source', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        style._order = ['maine-fill', 'maine-symbol', 'maine-line'];
        const objects = [
            {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 10, 'maine-fill')},
            {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 11, 'maine-line')}
        ] as unknown as RTTObject[];
        tile.rttObjects[0] = objects[0];
        tile.rttObjects[1] = objects[1];

        rtt.prepareForRender(style, 11, false);
        rtt.prepareForRender(style, 11, false);

        expect(tile.getRTT(0)).toBeUndefined();
        expect(tile.getRTT(1)).toBe(objects[1]);
    });

    test('keeps a texture rendered at the current zoom', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        const obj = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 10, 'maine-fill')} as unknown as RTTObject;
        tile.rttObjects[0] = obj;

        rtt.prepareForRender(style, 10, false);
        rtt.prepareForRender(style, 10, false);

        expect(tile.getRTT(0)).toBe(obj);
        expect(rtt.needsFollowUpFrame).toBe(false);
    });

    test('keeps a texture rendered at another zoom while the map is moving, and re-renders it once the map has stopped', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        const obj = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 10, 'maine-fill')} as unknown as RTTObject;
        tile.rttObjects[0] = obj;

        rtt.prepareForRender(style, 10.01, true);
        rtt.prepareForRender(style, 10.01, true);
        expect(tile.getRTT(0)).toBe(obj);
        expect(rtt.needsFollowUpFrame).toBe(true);

        rtt.prepareForRender(style, 10.01, false);
        expect(tile.getRTT(0)).toBeUndefined();
    });

    test('re-renders at most one tile with new source tiles per frame, nearest to the camera first, and keeps the others until their turn', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        const farTile = new Tile(new OverscaledTileID(3, 0, 2, 2, 2), 512);
        const farthestTile = new Tile(new OverscaledTileID(3, 0, 2, 3, 2), 512);
        const tiles = [tile, farTile, farthestTile];
        vi.spyOn(terrain.tileManager, 'getRenderableTiles').mockReturnValue(tiles);
        (vi.mocked(terrain.tileManager.getTerrainCoords)).mockReturnValue(Object.fromEntries(tiles.map(t => [t.tileID.key, t.tileID])));
        const renderedBeforeSourceTilesArrived = new RTTFingerprint({}, {maine: 0}, 0, 'maine-fill');
        const objects = tiles.map(t => {
            const obj = {texture: {}, size: 512} as unknown as RTTObject;
            markRendered(t, obj, renderedBeforeSourceTilesArrived);
            return obj;
        });
        (vi.mocked(painter.releaseRTT)).mockClear();

        rtt.prepareForRender(style, 0, false);
        expect(tile.getRTT(0)).toBeUndefined();
        expect(farTile.getRTT(0)).toBe(objects[1]);
        expect(farthestTile.getRTT(0)).toBe(objects[2]);
        expect(painter.releaseRTT).toHaveBeenCalledTimes(1);
        expect(rtt.needsFollowUpFrame).toBe(true);

        markRendered(tile, objects[0], new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 0, 'maine-fill'));
        rtt.prepareForRender(style, 0, false);
        expect(tile.getRTT(0)).toBe(objects[0]);
        expect(farTile.getRTT(0)).toBeUndefined();
        expect(farthestTile.getRTT(0)).toBe(objects[2]);
        expect(rtt.needsFollowUpFrame).toBe(true);

        markRendered(farTile, objects[1], new RTTFingerprint({maine: [farTile.tileID]}, {maine: 0}, 0, 'maine-fill'));
        rtt.prepareForRender(style, 0, false);
        expect(farthestTile.getRTT(0)).toBeUndefined();
        expect(rtt.needsFollowUpFrame).toBe(false);

    });

    test('a tile without a texture is rendered regardless of how many stale tiles were re-rendered this frame', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        const newTile = new Tile(new OverscaledTileID(3, 0, 2, 2, 2), 512);
        vi.spyOn(terrain.tileManager, 'getRenderableTiles').mockReturnValue([tile, newTile]);
        (vi.mocked(terrain.tileManager.getTerrainCoords)).mockReturnValue({[tile.tileID.key]: tile.tileID, [newTile.tileID.key]: newTile.tileID});
        tile.rttObjects[0] = {texture: {}, size: 512, fingerprint: new RTTFingerprint({}, {maine: 0}, 0, 'maine-fill')} as unknown as RTTObject;

        rtt.prepareForRender(style, 0, false);
        const acquireSpy = vi.spyOn(painter, 'acquireRTT');
        acquireSpy.mockClear();
        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);

        expect(acquireSpy).toHaveBeenCalledTimes(2);
        expect(tile.getRTT(0)).toBeTruthy();
        expect(newTile.getRTT(0)).toBeTruthy();

    });

    test('a layer leaving its zoom range re-renders every tile in the same frame once the zoom has settled, even while the map is moving', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        const trackLayer = {...lineLayer, id: 'maine-track', isHidden: (zoom: number) => zoom < 12} as any as LineStyleLayer;
        style._layers['maine-track'] = trackLayer;
        style._order = ['maine-fill', 'maine-track', 'maine-symbol'];
        const farTile = new Tile(new OverscaledTileID(3, 0, 2, 2, 2), 512);
        vi.spyOn(terrain.tileManager, 'getRenderableTiles').mockReturnValue([tile, farTile]);
        (vi.mocked(terrain.tileManager.getTerrainCoords)).mockReturnValue({[tile.tileID.key]: tile.tileID, [farTile.tileID.key]: farTile.tileID});
        const objects = [tile, farTile].map(t => {
            const obj = {texture: {}, size: 512} as unknown as RTTObject;
            markRendered(t, obj, new RTTFingerprint({maine: [t.tileID]}, {maine: 0}, 12, 'maine-fill,maine-track'));
            return obj;
        });

        rtt.prepareForRender(style, 11.98, true);
        expect(tile.getRTT(0)).toBe(objects[0]);
        expect(farTile.getRTT(0)).toBe(objects[1]);
        expect(rtt.needsFollowUpFrame).toBe(true);

        rtt.prepareForRender(style, 11.98, true);
        expect(tile.getRTT(0)).toBeUndefined();
        expect(farTile.getRTT(0)).toBeUndefined();
        expect(rtt.needsFollowUpFrame).toBe(false);
        delete style._layers['maine-track'];
    });

    test('a source data change releases immediately even while the zoom is changing', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 1} as any);
        const obj = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 4, 'maine-fill')} as unknown as RTTObject;
        tile.rttObjects[0] = obj;

        rtt.prepareForRender(style, 5, false);

        expect(tile.getRTT(0)).toBeUndefined();
        expect(rtt.needsFollowUpFrame).toBe(false);
    });

    test('prepare only queries sources rendered to texture', () => {
        const tileManager = () => ({
            getVisibleCoordinates: vi.fn().mockReturnValue([tile.tileID]),
            getSource: vi.fn().mockReturnValue({}),
            getState: vi.fn().mockReturnValue({revision: 0})
        });
        const maineTileManager = tileManager();
        const terrainTileManager = tileManager();
        const symbolTileManager = tileManager();
        const testStyle = {
            ...style,
            terrain: {source: 'terrainSource'},
            tileManagers: {
                maine: maineTileManager,
                terrainSource: terrainTileManager,
                symbols: symbolTileManager
            },
            _order: ['maine-fill', 'symbols'],
            _layers: {
                'maine-fill': fillLayer,
                symbols: {...symbolLayer, id: 'symbols', source: 'symbols'}
            }
        } as any as Style;

        (vi.mocked(terrain.tileManager.getTerrainCoords)).mockClear();
        rtt.prepareForRender(testStyle, 0, false);

        expect(maineTileManager.getVisibleCoordinates).toHaveBeenCalledTimes(1);
        expect(terrainTileManager.getVisibleCoordinates).not.toHaveBeenCalled();
        expect(symbolTileManager.getVisibleCoordinates).not.toHaveBeenCalled();
        expect(terrain.tileManager.getTerrainCoords).toHaveBeenCalledTimes(1);
        expect(Object.keys(rtt._coordsAscending)).toStrictEqual(['maine']);
    });

    test('drapes fill-extrusion ground occlusion into the preceding stack and fingerprints its source', () => {
        const buildingBucket = {
            programConfigurations: new globalThis.Map([['buildings', {}]]),
            layoutVertexBuffer: {},
            indexBuffer: {},
            segments: {}
        };
        const buildingTile = {
            tileID: tile.tileID,
            tileSize: 512,
            getBucket: () => buildingBucket
        };
        const buildingLayer = {
            id: 'buildings',
            type: 'fill-extrusion',
            source: 'buildings-src',
            isHidden: () => false,
            hasGroundOcclusion: () => true,
            paint: {
                get: (prop: string) => ({
                    'fill-extrusion-ambient-occlusion-ground-intensity': 0.8,
                    'fill-extrusion-ambient-occlusion-ground-radius': 4,
                    'fill-extrusion-opacity': 1,
                    'fill-extrusion-translate': [0, 0],
                    'fill-extrusion-translate-anchor': 'map'
                }[prop])
            }
        } as any as FillExtrusionStyleLayer;
        const buildingsGetState = vi.fn().mockReturnValue({revision: 0});
        const testStyle = {
            ...style,
            tileManagers: {
                ...style.tileManagers,
                'buildings-src': {
                    getVisibleCoordinates: () => [tile.tileID],
                    getSource: () => ({}),
                    getState: buildingsGetState,
                    getTile: () => buildingTile
                }
            },
            _order: ['maine-fill', 'maine-symbol', 'buildings'],
            _layers: {
                ...style._layers,
                buildings: buildingLayer
            }
        } as any as Style;

        rtt.prepareForRender(testStyle, 15, false);
        expect(Object.keys(rtt._coordsAscending)).toStrictEqual(['maine', 'buildings-src']);

        const frameRenderContext = createFrameRenderContext();
        const getProgramSpy = vi.spyOn(programCache, 'getProgram');
        getProgramSpy.mockClear();

        rtt.renderLayer(fillLayer, testStyle, frameRenderContext);
        rtt.renderLayer(symbolLayer, testStyle, frameRenderContext);

        expect(getProgramSpy).toHaveBeenCalledWith(expect.objectContaining({
            name: 'fillExtrusionGroundOcclusion',
            defines: []
        }));
        expect(getProgramSpy).toHaveBeenCalledWith(expect.objectContaining({
            name: 'fillExtrusionGroundOcclusion',
            defines: ['#define COMPOSITE']
        }));
        expect(painter.groundOcclusionFbo?.width).toBe(rtt.rttSize);
        expect(painter.groundOcclusionFbo?.height).toBe(rtt.rttSize);
        expect(tile.getRTT(0)).toBeDefined();

        // Unchanged buildings source keeps the cached RTT texture; a revision bump invalidates it.
        rtt.prepareForRender(testStyle, 15, false);
        expect(tile.getRTT(0)).toBeDefined();
        buildingsGetState.mockReturnValue({revision: 1});
        rtt.prepareForRender(testStyle, 15, false);
        expect(tile.getRTT(0)).toBeUndefined();

        // Turning ground occlusion off destroys the shared offscreen framebuffer.
        (buildingLayer as any).hasGroundOcclusion = () => false;
        const destroySpy = vi.spyOn(painter.groundOcclusionFbo, 'destroy');
        rtt.prepareForRender(testStyle, 15, false);
        expect(destroySpy).toHaveBeenCalledTimes(1);
        expect(painter.groundOcclusionFbo).toBeNull();
    });
});
