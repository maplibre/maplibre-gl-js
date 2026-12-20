import {beforeEach, describe, test, expect, vi} from 'vitest';
import {RenderToTexture} from './render_to_texture.ts';
import {RTTFingerprint} from './rtt_fingerprint.ts';
import {TerrainGPUResources} from './terrain_gpu_resources.ts';
import {getTerrainCoords} from './rtt_coords.ts';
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
import type {Painter} from '../render/painter.ts';
import type {RTTPool, RTTObject} from './rtt_pool.ts';
import type {ProgramCache} from './program_cache.ts';
import type {Bucket} from '../data/bucket.ts';

vi.mock(import('./rtt_coords.ts'));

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
        type: 'hillshade',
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
        drawFunctions: {
            terrainDepth: vi.fn(),
        }
    } as any as Painter;
    const pool = {
        acquire: (size: number) => createMockRTTObject(size),
        bind: vi.fn(),
        release: vi.fn(),
        clear: vi.fn(),
        destroy: vi.fn()
    } as any as RTTPool;
    const map = {painter} as Map;

    const tile = new Tile(new OverscaledTileID(3, 0, 2, 1, 2), 512);
    const tileManager = createRasterDEMTileManager();
    vi.spyOn(tileManager, 'getTileByID').mockReturnValue(tile);
    vi.spyOn(tileManager, 'getVisibleCoordinates').mockReturnValue([tile.tileID]);

    const maineTile = new Tile(tile.tileID, 512);
    maineTile.buckets[lineLayer.id] = {} as Bucket;
    let overlayTiles: Record<string, Tile> = {};
    const style = {
        tileManagers: {
            'maine': {
                getVisibleCoordinates: () => [tile.tileID],
                getSource: () => ({}),
                getState: vi.fn().mockReturnValue({revision: 0}),
                getTile: () => maineTile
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

    const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
    vi.mocked(getTerrainCoords).mockReturnValue({[tile.tileID.key]: tile.tileID});
    map.terrain = terrain;
    const terrainGPUResources = new TerrainGPUResources(painter, terrain.elevationProvider, createMapStore());

    let terrainTileIDs = [tile.tileID];
    const rtt = new RenderToTexture(painter, terrain.tileSize, pool);
    rtt.prepareForRender(style, 0, false, terrainTileIDs);
    painter.renderToTexture = rtt;

    beforeEach(() => {
        draw.mockClear();
        rtt.release();
        terrainTileIDs = [tile.tileID];
        rtt._setTerrainTileIDs(terrainTileIDs);
        overlayTiles = {};
        style._order = ['maine-fill', 'maine-symbol'];
        rtt._lastPrepareZoom = 0;
        vi.mocked(getTerrainCoords).mockReturnValue({[tile.tileID.key]: tile.tileID});
    });

    /** The textures a terrain tile holds, by stack. */
    function drapesOf(tileID: OverscaledTileID): Array<RTTObject | undefined> {
        if (!rtt._tiles.has(tileID.key)) rtt._setTerrainTileIDs(terrainTileIDs);
        return rtt._tiles.get(tileID.key).rttObjects;
    }

    function createFrameRenderContext(): FrameRenderContext {
        const frameRenderContext = new FrameRenderContext({projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, terrain, terrainGPUResources, data: createFrameRenderData(), context: painter.context, programCache, currentPass: 'offscreen', projection: null});
        vi.spyOn(frameRenderContext, 'renderTileClippingMasks').mockImplementation(() => {});
        return frameRenderContext;
    }

    function markRendered(renderedTile: Tile, obj: RTTObject, fingerprint: RTTFingerprint) {
        obj.fingerprint = fingerprint;
        drapesOf(renderedTile.tileID)[0] = obj;
    }

    test('should call painter with overlay tiles for terrain tile', () => {
        const renderLayerSpy = vi.spyOn(painter, 'renderLayer');
        rtt.prepareForRender(style, 0, false, terrainTileIDs);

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

    test('should clear tile cache when overlaid tiles change and return rtt object to the pool', () => {
        rtt.prepareForRender(style, 0, false, terrainTileIDs);

        const obj = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 0, 'maine-fill')} as unknown as RTTObject;
        drapesOf(tile.tileID)[0] = obj;

        const otherTileID = new OverscaledTileID(3, 0, 2, 2, 2);
        vi.mocked(getTerrainCoords).mockReturnValueOnce({[tile.tileID.key]: otherTileID});
        (vi.mocked(pool.release)).mockClear();

        rtt.prepareForRender(style, 0, false, terrainTileIDs);

        expect(drapesOf(tile.tileID)[0]).toBeUndefined();
        expect(pool.release).toHaveBeenCalledWith(obj);
    });

    test('should not clear tile cache if state remains same', () => {
        rtt.prepareForRender(style, 0, false, terrainTileIDs);
        drapesOf(tile.tileID)[0] = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 0, 'maine-fill')} as unknown as RTTObject;

        rtt.prepareForRender(style, 0, false, terrainTileIDs);

        expect(drapesOf(tile.tileID)[0]).toBeTruthy();
    });

    test('should render text after a line by not adding the text to the stack', () => {
        style._order = ['maine-fill', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false, terrainTileIDs);
        const frameRenderContext = createFrameRenderContext();
        expect(rtt._renderableLayerIds).toStrictEqual(['maine-fill', 'maine-symbol']);
        expect(rtt.renderLayer(fillLayer, style, frameRenderContext)).toBeTruthy();
        expect(rtt.renderLayer(symbolLayer, style, frameRenderContext)).toBeFalsy();
        expect(draw).toHaveBeenCalledTimes(1);
    });

    test('render symbol between rtt layers', () => {
        style._order = ['maine-background', 'maine-fill', 'maine-raster', 'maine-hillshade', 'maine-symbol', 'maine-line', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false, terrainTileIDs);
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
        rtt.prepareForRender(style, 0, false, terrainTileIDs);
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
        terrainTileIDs = [tile.tileID, drawnTile.tileID];
        vi.mocked(getTerrainCoords).mockReturnValue({[tile.tileID.key]: tile.tileID, [drawnTile.tileID.key]: drawnTile.tileID});
        style._order = ['maine-fill', 'maine-symbol', 'overlay-fill'];
        rtt.prepareForRender(style, 0, false, terrainTileIDs);
        const frameRenderContext = createFrameRenderContext();

        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);
        rtt.renderLayer(overlayFillLayer, style, frameRenderContext);

        expect(drapesOf(tile.tileID)[1]).toBeUndefined();
        expect(drapesOf(drawnTile.tileID)[1]).toBeDefined();
        expect(draw).toHaveBeenCalledTimes(3);
    });

    test('keeps the textures of a tile with a skipped stack while the zoom changes', () => {
        style._order = ['maine-fill', 'maine-symbol', 'overlay-fill'];
        rtt.prepareForRender(style, 10, false, terrainTileIDs);
        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);
        rtt.renderLayer(overlayFillLayer, style, frameRenderContext);
        const texture = drapesOf(tile.tileID)[0];

        rtt.prepareForRender(style, 10.5, true, terrainTileIDs);

        expect(drapesOf(tile.tileID)[0]).toBe(texture);
        expect(rtt.needsFollowUpFrame).toBe(true);
    });

    test('releases the texture of a stack the layers no longer form', () => {
        style._order = ['maine-fill', 'maine-symbol'];
        drapesOf(tile.tileID)[0] = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 10, 'maine-fill')} as unknown as RTTObject;
        drapesOf(tile.tileID)[2] = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 10, 'maine-line')} as unknown as RTTObject;

        rtt.prepareForRender(style, 10.5, false, terrainTileIDs);
        expect(drapesOf(tile.tileID)[2]).toBeDefined();
        expect(rtt.needsFollowUpFrame).toBe(true);

        rtt.prepareForRender(style, 10.5, false, terrainTileIDs);
        expect(drapesOf(tile.tileID)[2]).toBeUndefined();
        expect(rtt.needsFollowUpFrame).toBe(false);
    });

    test('should clear tile cache on source state update', () => {
        const state = {revision: 0};
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue(state as any);

        drapesOf(tile.tileID)[0] = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 0, 'maine-fill')} as unknown as RTTObject;

        rtt.prepareForRender(style, 0, false, terrainTileIDs);
        expect(drapesOf(tile.tileID)[0]).toBeTruthy();

        state.revision = 1;
        rtt.prepareForRender(style, 0, false, terrainTileIDs);
        expect(drapesOf(tile.tileID)[0]).toBeUndefined();
    });

    test('cache miss acquires an rtt object from the pool and keeps it for the tile', () => {
        style._order = ['maine-fill', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false, terrainTileIDs);

        const acquireSpy = vi.spyOn(pool, 'acquire');
        acquireSpy.mockClear();

        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);

        expect(acquireSpy).toHaveBeenCalledWith(rtt.rttSize);
        expect(drapesOf(tile.tileID)[0]).toBeTruthy();
        expect(drapesOf(tile.tileID)[0].size).toBe(rtt.rttSize);
    });

    test('rebuilds the texture mip chain once the stack has been rendered into it', () => {
        style._order = ['maine-fill', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false, terrainTileIDs);

        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);

        expect(drapesOf(tile.tileID)[0].texture.generateMipmap).toHaveBeenCalledTimes(1);
    });

    test('terrain samples the texture with trilinear filtering', () => {
        style._order = ['maine-fill', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false, terrainTileIDs);

        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);

        expect(drapesOf(tile.tileID)[0].texture.bind).toHaveBeenCalledWith('linear', 'clamp-to-edge', {minFilter: 'linear', mipmapFilter: 'linear'});
    });

    test('cache hit reuses cached RTT and skips acquire', () => {
        style._order = ['maine-fill', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false, terrainTileIDs);

        const cached = createMockRTTObject(rtt.rttSize) as unknown as RTTObject;
        drapesOf(tile.tileID)[0] = cached;

        const acquireSpy = vi.spyOn(pool, 'acquire');
        acquireSpy.mockClear();

        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);

        expect(acquireSpy).not.toHaveBeenCalled();
        expect(drapesOf(tile.tileID)[0]).toBe(cached);
    });

    test('renderLayer records the fingerprint including the render zoom', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        style._order = ['maine-fill', 'maine-symbol'];
        rtt.prepareForRender(style, 0, false, terrainTileIDs);

        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);

        expect(new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 0, 'maine-fill').difference(drapesOf(tile.tileID)[0].fingerprint)).toBe('none');
    });

    test('re-renders a texture rendered at another zoom once the zoom settles', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        const obj = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 10, 'maine-fill')} as unknown as RTTObject;
        drapesOf(tile.tileID)[0] = obj;

        rtt.prepareForRender(style, 11, false, terrainTileIDs);
        // the zoom is still changing: keep the texture, but ask for the settling frame
        expect(drapesOf(tile.tileID)[0]).toBe(obj);
        expect(rtt.needsFollowUpFrame).toBe(true);

        rtt.prepareForRender(style, 11, false, terrainTileIDs);
        // the zoom has settled: release, so this frame re-renders at the on-screen zoom
        expect(drapesOf(tile.tileID)[0]).toBeUndefined();
        expect(rtt.needsFollowUpFrame).toBe(false);
    });

    test('re-renders only the stack rendered at another zoom when two stacks share a source', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        style._order = ['maine-fill', 'maine-symbol', 'maine-line'];
        const objects = [
            {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 10, 'maine-fill')},
            {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 11, 'maine-line')}
        ] as unknown as RTTObject[];
        drapesOf(tile.tileID)[0] = objects[0];
        drapesOf(tile.tileID)[1] = objects[1];

        rtt.prepareForRender(style, 11, false, terrainTileIDs);
        rtt.prepareForRender(style, 11, false, terrainTileIDs);

        expect(drapesOf(tile.tileID)[0]).toBeUndefined();
        expect(drapesOf(tile.tileID)[1]).toBe(objects[1]);
    });

    test('keeps a texture rendered at the current zoom', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        const obj = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 10, 'maine-fill')} as unknown as RTTObject;
        drapesOf(tile.tileID)[0] = obj;

        rtt.prepareForRender(style, 10, false, terrainTileIDs);
        rtt.prepareForRender(style, 10, false, terrainTileIDs);

        expect(drapesOf(tile.tileID)[0]).toBe(obj);
        expect(rtt.needsFollowUpFrame).toBe(false);
    });

    test('keeps a texture rendered at another zoom while the map is moving, and re-renders it once the map has stopped', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        const obj = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 10, 'maine-fill')} as unknown as RTTObject;
        drapesOf(tile.tileID)[0] = obj;

        rtt.prepareForRender(style, 10.01, true, terrainTileIDs);
        rtt.prepareForRender(style, 10.01, true, terrainTileIDs);
        expect(drapesOf(tile.tileID)[0]).toBe(obj);
        expect(rtt.needsFollowUpFrame).toBe(true);

        rtt.prepareForRender(style, 10.01, false, terrainTileIDs);
        expect(drapesOf(tile.tileID)[0]).toBeUndefined();
    });

    test('re-renders at most one tile with new source tiles per frame, nearest to the camera first, and keeps the others until their turn', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        const farTile = new Tile(new OverscaledTileID(3, 0, 2, 2, 2), 512);
        const farthestTile = new Tile(new OverscaledTileID(3, 0, 2, 3, 2), 512);
        const tiles = [tile, farTile, farthestTile];
        terrainTileIDs = tiles.map(t => t.tileID);
        vi.mocked(getTerrainCoords).mockReturnValue(Object.fromEntries(tiles.map(t => [t.tileID.key, t.tileID])));
        const renderedBeforeSourceTilesArrived = new RTTFingerprint({}, {maine: 0}, 0, 'maine-fill');
        const objects = tiles.map(t => {
            const obj = {texture: {}, size: 512} as unknown as RTTObject;
            markRendered(t, obj, renderedBeforeSourceTilesArrived);
            return obj;
        });
        (vi.mocked(pool.release)).mockClear();

        rtt.prepareForRender(style, 0, false, terrainTileIDs);
        expect(drapesOf(tile.tileID)[0]).toBeUndefined();
        expect(drapesOf(farTile.tileID)[0]).toBe(objects[1]);
        expect(drapesOf(farthestTile.tileID)[0]).toBe(objects[2]);
        expect(pool.release).toHaveBeenCalledTimes(1);
        expect(rtt.needsFollowUpFrame).toBe(true);

        markRendered(tile, objects[0], new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 0, 'maine-fill'));
        rtt.prepareForRender(style, 0, false, terrainTileIDs);
        expect(drapesOf(tile.tileID)[0]).toBe(objects[0]);
        expect(drapesOf(farTile.tileID)[0]).toBeUndefined();
        expect(drapesOf(farthestTile.tileID)[0]).toBe(objects[2]);
        expect(rtt.needsFollowUpFrame).toBe(true);

        markRendered(farTile, objects[1], new RTTFingerprint({maine: [farTile.tileID]}, {maine: 0}, 0, 'maine-fill'));
        rtt.prepareForRender(style, 0, false, terrainTileIDs);
        expect(drapesOf(farthestTile.tileID)[0]).toBeUndefined();
        expect(rtt.needsFollowUpFrame).toBe(false);

    });

    test('a tile without a texture is rendered regardless of how many stale tiles were re-rendered this frame', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        const newTile = new Tile(new OverscaledTileID(3, 0, 2, 2, 2), 512);
        terrainTileIDs = [tile.tileID, newTile.tileID];
        vi.mocked(getTerrainCoords).mockReturnValue({[tile.tileID.key]: tile.tileID, [newTile.tileID.key]: newTile.tileID});
        drapesOf(tile.tileID)[0] = {texture: {}, size: 512, fingerprint: new RTTFingerprint({}, {maine: 0}, 0, 'maine-fill')} as unknown as RTTObject;

        rtt.prepareForRender(style, 0, false, terrainTileIDs);
        const acquireSpy = vi.spyOn(pool, 'acquire');
        acquireSpy.mockClear();
        const frameRenderContext = createFrameRenderContext();
        rtt.renderLayer(fillLayer, style, frameRenderContext);
        rtt.renderLayer(symbolLayer, style, frameRenderContext);

        expect(acquireSpy).toHaveBeenCalledTimes(2);
        expect(drapesOf(tile.tileID)[0]).toBeTruthy();
        expect(drapesOf(newTile.tileID)[0]).toBeTruthy();

    });

    test('a layer leaving its zoom range re-renders every tile in the same frame once the zoom has settled, even while the map is moving', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 0} as any);
        const trackLayer = {...lineLayer, id: 'maine-track', isHidden: (zoom: number) => zoom < 12} as any as LineStyleLayer;
        style._layers['maine-track'] = trackLayer;
        style._order = ['maine-fill', 'maine-track', 'maine-symbol'];
        const farTile = new Tile(new OverscaledTileID(3, 0, 2, 2, 2), 512);
        terrainTileIDs = [tile.tileID, farTile.tileID];
        vi.mocked(getTerrainCoords).mockReturnValue({[tile.tileID.key]: tile.tileID, [farTile.tileID.key]: farTile.tileID});
        const objects = [tile, farTile].map(t => {
            const obj = {texture: {}, size: 512} as unknown as RTTObject;
            markRendered(t, obj, new RTTFingerprint({maine: [t.tileID]}, {maine: 0}, 12, 'maine-fill,maine-track'));
            return obj;
        });

        rtt.prepareForRender(style, 11.98, true, terrainTileIDs);
        expect(drapesOf(tile.tileID)[0]).toBe(objects[0]);
        expect(drapesOf(farTile.tileID)[0]).toBe(objects[1]);
        expect(rtt.needsFollowUpFrame).toBe(true);

        rtt.prepareForRender(style, 11.98, true, terrainTileIDs);
        expect(drapesOf(tile.tileID)[0]).toBeUndefined();
        expect(drapesOf(farTile.tileID)[0]).toBeUndefined();
        expect(rtt.needsFollowUpFrame).toBe(false);
        delete style._layers['maine-track'];
    });

    test('a source data change releases immediately even while the zoom is changing', () => {
        (vi.mocked(style.tileManagers['maine'].getState)).mockReturnValue({revision: 1} as any);
        const obj = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 4, 'maine-fill')} as unknown as RTTObject;
        drapesOf(tile.tileID)[0] = obj;

        rtt.prepareForRender(style, 5, false, terrainTileIDs);

        expect(drapesOf(tile.tileID)[0]).toBeUndefined();
        expect(rtt.needsFollowUpFrame).toBe(false);
    });

    test('release without a tile releases the textures of every terrain tile', () => {
        const farTile = new OverscaledTileID(3, 0, 2, 2, 2);
        terrainTileIDs = [tile.tileID, farTile];
        const objects = terrainTileIDs.map(tileID => drapesOf(tileID)[0] = {texture: {}, size: 512} as unknown as RTTObject);
        vi.mocked(pool.release).mockClear();

        rtt.release();

        expect(pool.release).toHaveBeenCalledTimes(2);
        expect(pool.release).toHaveBeenCalledWith(objects[0]);
        expect(pool.release).toHaveBeenCalledWith(objects[1]);
        expect(drapesOf(tile.tileID)[0]).toBeUndefined();
        expect(drapesOf(farTile)[0]).toBeUndefined();
    });

    test('release releases the textures of the matching tile, its ancestors, and its descendants', () => {
        const parent = new OverscaledTileID(1, 0, 1, 0, 0);
        const same = new OverscaledTileID(2, 0, 2, 1, 1);
        const child = new OverscaledTileID(3, 0, 3, 3, 2);
        const sibling = new OverscaledTileID(2, 0, 2, 0, 0);
        terrainTileIDs = [parent, same, child, sibling];
        const objects = terrainTileIDs.map(tileID => drapesOf(tileID)[0] = {texture: {}, size: 512} as unknown as RTTObject);
        vi.mocked(pool.release).mockClear();

        rtt.release(same);

        expect(drapesOf(parent)[0]).toBeUndefined();
        expect(drapesOf(same)[0]).toBeUndefined();
        expect(drapesOf(child)[0]).toBeUndefined();
        expect(drapesOf(sibling)[0]).toBe(objects[3]);
        expect(pool.release).toHaveBeenCalledTimes(3);
    });

    test('releases the textures of a terrain tile that left the view', () => {
        const obj = {texture: {}, size: 512, fingerprint: new RTTFingerprint({maine: [tile.tileID]}, {maine: 0}, 0, 'maine-fill')} as unknown as RTTObject;
        drapesOf(tile.tileID)[0] = obj;
        vi.mocked(pool.release).mockClear();

        rtt.prepareForRender(style, 0, false, [new OverscaledTileID(3, 0, 2, 2, 2)]);

        expect(pool.release).toHaveBeenCalledWith(obj);
    });

    test('destroy releases every texture and destroys the pool', () => {
        const obj = {texture: {}, size: 512} as unknown as RTTObject;
        drapesOf(tile.tileID)[0] = obj;
        vi.mocked(pool.release).mockClear();

        rtt.destroy();

        expect(pool.release).toHaveBeenCalledWith(obj);
        expect(pool.destroy).toHaveBeenCalled();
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

        vi.mocked(getTerrainCoords).mockClear();
        rtt.prepareForRender(testStyle, 0, false, terrainTileIDs);

        expect(maineTileManager.getVisibleCoordinates).toHaveBeenCalledTimes(1);
        expect(terrainTileManager.getVisibleCoordinates).not.toHaveBeenCalled();
        expect(symbolTileManager.getVisibleCoordinates).not.toHaveBeenCalled();
        expect(getTerrainCoords).toHaveBeenCalledTimes(1);
        expect(Object.keys(rtt._coordsAscending)).toStrictEqual(['maine']);
    });
});
