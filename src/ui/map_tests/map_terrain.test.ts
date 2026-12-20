import {describe, beforeEach, afterEach, test, expect, vi, type MockInstance} from 'vitest';
import {createMap, beforeMapTest, waitForEvent, createTerrain, createDEM, waitForMetadataEvent, createDrawnSurface} from '../../util/test/util.ts';
import simulate from '../../../test/unit/lib/simulate_interaction.ts';
import {LngLat, earthRadius} from '../../geo/lng_lat.ts';
import {MercatorCoordinate, mercatorWorldCoordinateHelper} from '../../geo/mercator_coordinate.ts';
import {fakeServer, type FakeServer} from 'nise';
import {createCameraViewState} from '../../store/camera_view_state.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';
import {projectCamera} from '../../camera/project_camera.ts';
import {getCameraPoint} from '../../camera/projected_camera.ts';
import {setPitch, setZoom} from '../../camera/camera_updates.ts';
import {OverscaledTileID} from '../../tile/tile_id.ts';
import {AttributionControl, defaultAttributionControlOptions} from '../control/attribution_control.ts';
import {ImageRequest} from '../../util/image_request.ts';
import {RTTPool, type RTTObject} from '../../webgl/rtt_pool.ts';
import {getTerrainSkirtLength} from '../../webgl/terrain_gpu_resources.ts';
import {MapSourceDataEvent, MapStyleDataEvent} from '../events.ts';
import * as timeControl from '../../util/time_control.ts';

import type {Map, MapOptions} from '../map.ts';
import type {Terrain} from '../../render/terrain.ts';
import type {CustomLayerInterface} from '../../style/style_layer/custom_style_layer.ts';
import type {RasterDEMTileSource} from '../../source/raster_dem_tile_source.ts';
import type {Tile} from '../../tile/tile.ts';

/** A raster-dem source whose tiles load only when a test lands them, see {@link landDemTiles}. */
type WaitingDem = {
    source: RasterDEMTileSource;
    tiles: WaitingDemTile[];
};

type WaitingDemTile = {
    tile: Tile;
    resolve: () => void;
};

let server: FakeServer;
let map: Map;

beforeEach(() => {
    beforeMapTest();
    global.fetch = null;
    server = fakeServer.create();
    map = createMap();
});

afterEach(() => {
    server.restore();
});

describe('setTerrain', () => {
    afterEach(() => {
        map.remove();
        vi.restoreAllMocks();
    });

    test('a hillshade layer and the terrain on one DEM source each load the tiles of their own zoom', async () => {
        await map.once('load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']});
        await waitForMetadataEvent(map.getSource<RasterDEMTileSource>('dem'));
        map.addLayer({id: 'hillshade', type: 'hillshade', source: 'dem'});
        map.setZoom(11);

        map.setTerrain({source: 'dem'});
        map.redraw();

        const tileManager = map.style.tileManagers.dem;
        const zooms = tileManager.getIds().map(id => tileManager.getTileByID(id).tileID.canonical.z);
        const zoomOfHillshadeTiles = 11;
        const zoomsOfTerrainTiles = [5, 9, 10];
        expect([...new Set(zooms)]).toEqual([...zoomsOfTerrainTiles, zoomOfHillshadeTiles]);
    });

    test('fires an error and does not apply terrain the spec rejects', async () => {
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256});
        const errorSpy = vi.fn();
        map.on('error', errorSpy);

        map.setTerrain({source: 'dem', nonsense: 1} as any);

        expect(errorSpy).toHaveBeenCalledTimes(1);
        expect(errorSpy.mock.calls[0][0].error.message).toContain('unknown property "nonsense"');
        expect(map.getTerrain()).toBeNull();
    });

    test('keeps the terrain it has when a new style names a terrain source the style does not have', async () => {
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256});
        map.setTerrain({source: 'dem'});

        expect(() => map.style.setState({...map.getStyle(), terrain: {source: 'missing'}})).toThrow('there exists no source with ID: missing');

        expect(map.getTerrain()).toEqual({source: 'dem'});
        expect(map.getStyle().terrain).toEqual({source: 'dem'});
    });

    test('applies terrain the spec accepts', async () => {
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256});
        const errorSpy = vi.fn();
        map.on('error', errorSpy);

        map.setTerrain({source: 'dem', exaggeration: 2});

        expect(errorSpy).not.toHaveBeenCalled();
        expect(map.getTerrain()).toEqual({source: 'dem', exaggeration: 2});
    });

    test('ignores the data events a style still fires after the map is removed', async () => {
        map = createMap({style: {
            version: 8,
            sources: {dem: {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']}},
            layers: [],
            terrain: {source: 'dem'}
        }});
        await map.once('style.load');
        const {style} = map;

        map.remove();

        expect(() => style.fire(new MapStyleDataEvent('data'))).not.toThrow();
        expect(() => style.fire(new MapSourceDataEvent('data', {sourceId: 'dem', sourceDataType: 'content'}))).not.toThrow();
        map = createMap();
    });

    test('has the terrain source of a stylesheet keep tiles for the terrain', async () => {
        map.remove();
        map = createMap({style: {
            version: 8,
            sources: {dem: {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']}},
            layers: [],
            terrain: {source: 'dem'}
        }});
        await map.once('style.load');

        expect(map.style.tileManagers.dem.isNeeded()).toBe(true);
    });

    test('applies terrain set on a map created without a style', () => {
        map.remove();
        map = createMap({deleteStyle: true});
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256});
        const onTerrain = vi.fn();
        map.on('terrain', onTerrain);

        map.setTerrain({source: 'dem'});

        expect(map.terrain).toBeTruthy();
        expect(onTerrain).toHaveBeenCalledTimes(1);
    });

    test('fires the terrain event each time the terrain is set, also to what it already was', async () => {
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256});
        const terrain = {source: 'dem'};
        const onTerrain = vi.fn();
        map.on('terrain', () => onTerrain(map.getTerrain(), Boolean(map.terrain)));

        map.setTerrain(terrain);
        map.setTerrain(terrain);
        map.setTerrain(null);

        expect(onTerrain.mock.calls).toEqual([[terrain, true], [terrain, true], [null, false]]);
    });

    test('does not fire the terrain event when a map without terrain is left without one', async () => {
        const onTerrain = vi.fn();
        map.on('terrain', onTerrain);

        await map.once('style.load');
        map.setTerrain(null);

        expect(onTerrain).not.toHaveBeenCalled();
        expect(map.terrain).toBeNull();
    });

    test('reads the new source when its source is removed and added again', async () => {
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']});
        map.setTerrain({source: 'dem', exaggeration: 2});

        map.removeSource('dem');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256});

        expect(map.terrain.tileManager.getSource()).toBe(map.getSource('dem'));
        expect(map.style.tileManagers.dem.isNeeded()).toBe(true);
        expect(map.getTerrain()).toEqual({source: 'dem', exaggeration: 2});
    });

    test('reads the new source when a new style changes its source and not the terrain', async () => {
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']});
        map.setTerrain({source: 'dem'});
        const oldSource = map.getSource('dem');

        const style = map.getStyle();
        map.setStyle({...style, sources: {dem: {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256}}});

        expect(map.getSource('dem')).not.toBe(oldSource);
        expect(map.terrain.tileManager.getSource()).toBe(map.getSource('dem'));
        expect(map.style.tileManagers.dem.isNeeded()).toBe(true);
    });

    test('is set once when a whole new style with the same terrain loads', async () => {
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']});
        map.setTerrain({source: 'dem'});
        const onTerrain = vi.fn();
        map.on('terrain', onTerrain);

        map.setStyle(map.getStyle(), {diff: false});
        await map.once('style.load');

        expect(onTerrain).toHaveBeenCalledTimes(1);
        expect(map.terrain.tileManager.getSource()).toBe(map.getSource('dem'));
    });

    test('reloads the terrain source only when the map had no terrain before', async () => {
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256});
        const reload = vi.spyOn(map.style.tileManagers.dem, 'reload');

        map.setTerrain({source: 'dem'});
        expect(reload).toHaveBeenCalledTimes(1);

        map.setTerrain({source: 'dem', exaggeration: 2});
        expect(reload).toHaveBeenCalledTimes(1);
    });

    test('removing terrain frees the drape textures', async () => {
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256});
        map.setTerrain({source: 'dem'});
        const destroy = vi.spyOn(map.painter.renderToTexture, 'destroy');

        map.setTerrain(null);

        expect(destroy).toHaveBeenCalledTimes(1);
        expect(map.painter.renderToTexture).toBeNull();
    });

    test('resets the elevation cache of the terrain only when the terrain tiles in view change', async () => {
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256});
        map.setTerrain({source: 'dem'});
        map.redraw();
        const resetElevationCache = vi.spyOn(map.terrain, 'resetElevationCache');

        map.redraw();
        expect(resetElevationCache).not.toHaveBeenCalled();

        map.jumpTo({zoom: map.getZoom() + 2});
        map.redraw();
        expect(resetElevationCache).toHaveBeenCalledTimes(1);
    });

    test('forwards the deprecated drawing members of the terrain to the GPU resources of the terrain', async () => {
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256});
        map.setTerrain({source: 'dem'});
        const gpuResources = map.painter.terrainGPUResources;
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const texture = map.painter.context.gl.createTexture();

        map.terrain.meshSize = 64;

        expect(gpuResources.meshSize).toBe(64);
        expect(map.terrain.getTerrainMesh(tileID, false)).toBe(gpuResources.getMesh(tileID, false));
        expect(map.terrain.getTerrainData(tileID)).toEqual(gpuResources.getTerrainData(tileID));
        expect(map.terrain.getFramebuffer()).toBe(gpuResources.getDepthFramebuffer());
        expect(map.terrain.getHeightMapFramebuffer(texture)).toBe(gpuResources.getHeightMapFramebuffer(texture));
        expect(map.terrain.getSkirtLength(3)).toBe(getTerrainSkirtLength(3, mercatorWorldCoordinateHelper));
    });

    test('the deprecated tileManager of the terrain makes one or all of its tiles draw their layers again', async () => {
        vi.spyOn(ImageRequest, 'getImage').mockResolvedValue({data: null});
        map = createMap({zoom: 14, style: {
            version: 8,
            sources: {dem: {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256}},
            layers: [],
            terrain: {source: 'dem'}
        }});
        const renderToTerrainTile = vi.fn();
        await map.once('load');
        map.addLayer({id: 'custom', type: 'custom', render: () => {}, renderToTerrainTile, terrainTileRevision: 0});
        await map.once('idle');
        const tiles = map.terrain.tileManager.getRenderableTiles();
        renderToTerrainTile.mockClear();

        map.terrain.tileManager.releaseRTT(tiles[0].tileID);
        map.triggerRepaint();
        await map.once('idle');
        expect(renderToTerrainTile).toHaveBeenCalledTimes(1);

        renderToTerrainTile.mockClear();
        map.terrain.tileManager.releaseAllRTT();
        map.triggerRepaint();
        await map.once('idle');
        expect(tiles.length).toBeGreaterThan(1);
        expect(renderToTerrainTile).toHaveBeenCalledTimes(tiles.length);
    });

    test('destroys the drapes a zoom out leaves unused once the map is at rest', async () => {
        vi.spyOn(ImageRequest, 'getImage').mockResolvedValue({data: null});
        map = createMap({zoom: 14, style: {
            version: 8,
            sources: {
                dem: {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256},
                land: {type: 'geojson', data: {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: [[[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]]]}}}
            },
            layers: [{id: 'land', type: 'fill', source: 'land'}],
            terrain: {source: 'dem'}
        }});
        const acquireRTT = vi.spyOn(RTTPool.prototype, 'acquire');
        await map.once('idle');
        const drapesAtZoom14 = [...new Set(acquireRTT.mock.results.map(({value}) => value as RTTObject))];
        for (const drape of drapesAtZoom14) vi.spyOn(drape.texture, 'destroy');
        const terrainTilesAtZoom14 = map.terrain.update(map._camera.projectedCamera).length;

        map.jumpTo({zoom: 0});
        await map.once('idle');

        const terrainTilesAtZoom0 = map.terrain.update(map._camera.projectedCamera).length;
        expect(terrainTilesAtZoom0).toBeLessThan(terrainTilesAtZoom14);
        const destroyedDrapes = drapesAtZoom14.filter(({texture}) => vi.mocked(texture.destroy).mock.calls.length > 0);
        expect(destroyedDrapes).toHaveLength(drapesAtZoom14.length - terrainTilesAtZoom0);
    });

    test('drops the previous source attribution when switching terrain to a new source', async () => {
        const attribution = new AttributionControl();
        map.addControl(attribution);
        await map.once('style.load');
        const demALoaded = waitForEvent(map, 'sourcedata', (e) => e.sourceId === 'dem-a' && e.sourceDataType === 'metadata');
        const demBLoaded = waitForEvent(map, 'sourcedata', (e) => e.sourceId === 'dem-b' && e.sourceDataType === 'metadata');
        map.addSource('dem-a', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256, attribution: 'DEM A'});
        map.addSource('dem-b', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256, attribution: 'DEM B'});
        await Promise.all([demALoaded, demBLoaded]);

        map.setTerrain({source: 'dem-a'});
        const terrainEvent = map.once('terrain');
        map.setTerrain({source: 'dem-b'});
        await terrainEvent;

        const innerContainer = map.getContainer().querySelector('.maplibregl-ctrl-attrib-inner');
        expect(innerContainer.innerHTML).toBe(`DEM B | ${defaultAttributionControlOptions.customAttribution}`);
    });

    test('invalidates cached elevation when terrain source data changes without a tile', async () => {
        await map.once('load');
        map.addSource('terrainrgb', {
            type: 'raster-dem',
            tiles: ['http://example.com/{z}/{x}/{y}.png']
        });
        map.setTerrain({source: 'terrainrgb'});
        if (!map.terrain) throw new Error('Expected terrain to be set');
        const resetElevationCache = vi.spyOn(map.terrain, 'resetElevationCache');

        map.getSource('terrainrgb').fire(new MapSourceDataEvent('data', {sourceDataType: 'content'}));

        expect(resetElevationCache).toHaveBeenCalledTimes(1);
    });

    test('invalidates terrain depth only for tiles from the terrain source', async () => {
        await map.once('load');
        const terrainLoaded = waitForEvent(map, 'sourcedata', (e) => e.sourceId === 'terrainrgb' && e.sourceDataType === 'metadata');
        const otherLoaded = waitForEvent(map, 'sourcedata', (e) => e.sourceId === 'other' && e.sourceDataType === 'metadata');
        map.addSource('terrainrgb', {
            type: 'raster-dem',
            tiles: ['http://example.com/{z}/{x}/{y}.png']
        });
        map.addSource('other', {
            type: 'raster-dem',
            tiles: ['http://example.com/other/{z}/{x}/{y}.png']
        });
        await Promise.all([terrainLoaded, otherLoaded]);

        map.setTerrain({source: 'terrainrgb'});
        const markTerrainDepthDirty = vi.spyOn(map.painter.terrainGPUResources, 'markDepthDirty');

        const terrainSource = map.getSource('terrainrgb');
        const otherSource = map.getSource('other');
        expect(terrainSource).toBeDefined();
        expect(otherSource).toBeDefined();
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const tile = {tileID};

        otherSource.fire(new MapSourceDataEvent('data', {tile, coord: tileID}));
        expect(markTerrainDepthDirty).not.toHaveBeenCalled();

        terrainSource.fire(new MapSourceDataEvent('data', {sourceDataType: 'content'}));
        expect(markTerrainDepthDirty).not.toHaveBeenCalled();

        terrainSource.fire(new MapSourceDataEvent('data', {tile, coord: tileID}));
        expect(markTerrainDepthDirty).toHaveBeenCalledTimes(1);

        terrainSource.fire(new MapSourceDataEvent('data', {tile, coord: tileID, sourceDataType: 'content'}));
        expect(markTerrainDepthDirty).toHaveBeenCalledTimes(2);
    });

    test('re-places symbols when terrain is set', async () => {
        await map.once('load');
        map.addSource('terrainrgb', {
            type: 'raster-dem',
            tiles: ['http://example.com/{z}/{x}/{y}.png']
        });
        const triggerSymbolPlacement = vi.spyOn(map.style, 'triggerSymbolPlacement');

        map.setTerrain({source: 'terrainrgb'});

        expect(triggerSymbolPlacement).toHaveBeenCalledTimes(1);
    });

    test('re-places symbols when terrain source data changes, but not for data from another source', async () => {
        await map.once('load');
        map.addSource('terrainrgb', {
            type: 'raster-dem',
            tiles: ['http://example.com/{z}/{x}/{y}.png']
        });
        map.setTerrain({source: 'terrainrgb'});
        const triggerSymbolPlacement = vi.spyOn(map.style, 'triggerSymbolPlacement');

        map._terrainDataCallback({
            dataType: 'source',
            sourceId: 'other',
            sourceDataType: 'content',
            source: {type: 'geojson'}
        } as any);
        expect(triggerSymbolPlacement).not.toHaveBeenCalled();

        map._terrainDataCallback({
            dataType: 'source',
            sourceId: 'terrainrgb',
            sourceDataType: 'content',
            source: {type: 'raster-dem'}
        } as any);
        expect(triggerSymbolPlacement).toHaveBeenCalledTimes(1);
    });
});

describe('terrainTileRevision', () => {
    afterEach(() => {
        map.remove();
        vi.restoreAllMocks();
    });

    test('draws the terrain tiles of a custom layer again when it changes, and only then', async () => {
        vi.spyOn(ImageRequest, 'getImage').mockResolvedValue({data: null});
        map = createMap({zoom: 14, style: {
            version: 8,
            sources: {dem: {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256}},
            layers: [],
            terrain: {source: 'dem'}
        }});
        const renderToTerrainTile = vi.fn();
        const layer = {id: 'custom', type: 'custom' as const, render: () => {}, renderToTerrainTile, terrainTileRevision: 0};
        await map.once('load');
        map.addLayer(layer);
        await map.once('idle');
        const terrainTiles = map.terrain.update(map._camera.projectedCamera).length;
        renderToTerrainTile.mockClear();

        map.triggerRepaint();
        await map.once('idle');
        expect(renderToTerrainTile).not.toHaveBeenCalled();

        layer.terrainTileRevision++;
        map.triggerRepaint();
        await map.once('idle');
        expect(terrainTiles).toBeGreaterThan(0);
        expect(renderToTerrainTile).toHaveBeenCalledTimes(terrainTiles);
    });

    test('keeps the terrain tiles of a custom layer below a layer that is not draped when one above it changes', async () => {
        vi.spyOn(ImageRequest, 'getImage').mockResolvedValue({data: null});
        map = createMap({zoom: 14, style: {
            version: 8,
            sources: {dem: {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256}},
            layers: [],
            terrain: {source: 'dem'}
        }});
        const renderBelowToTerrainTile = vi.fn();
        const renderAboveToTerrainTile = vi.fn();
        const below = {id: 'below', type: 'custom' as const, render: () => {}, renderToTerrainTile: renderBelowToTerrainTile, terrainTileRevision: 0};
        const notDraped = {id: 'not-draped', type: 'custom' as const, render: () => {}};
        const above = {id: 'above', type: 'custom' as const, render: () => {}, renderToTerrainTile: renderAboveToTerrainTile, terrainTileRevision: 0};
        await map.once('load');
        map.addLayer(below);
        map.addLayer(notDraped);
        map.addLayer(above);
        await map.once('idle');
        const terrainTiles = map.terrain.update(map._camera.projectedCamera).length;
        renderBelowToTerrainTile.mockClear();
        renderAboveToTerrainTile.mockClear();

        above.terrainTileRevision++;
        map.triggerRepaint();
        await map.once('idle');

        expect(terrainTiles).toBeGreaterThan(0);
        expect(renderAboveToTerrainTile).toHaveBeenCalledTimes(terrainTiles);
        expect(renderBelowToTerrainTile).not.toHaveBeenCalled();
    });
});

describe('renderTerrainHeightMap', () => {
    afterEach(() => {
        map.remove();
        vi.restoreAllMocks();
    });

    test('draws the terrain height map into the texture of a custom layer', async () => {
        vi.spyOn(ImageRequest, 'getImage').mockResolvedValue({data: null});
        map = createMap({zoom: 14, style: {
            version: 8,
            sources: {dem: {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256}},
            layers: [],
            terrain: {source: 'dem'}
        }});
        const gl = map.painter.context.gl;
        const texture = gl.createTexture();
        const layer: CustomLayerInterface = {
            id: 'custom',
            type: 'custom',
            render: () => {},
            prerender: (_gl, options) => options.renderTerrainHeightMap({texture, width: 64, height: 32, bounds: [0.5, 0.25, 0.75, 0.5]})
        };
        await map.once('load');
        map.addLayer(layer);
        await map.once('idle');

        expect(gl.framebufferTexture2D).toHaveBeenCalledWith(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        expect(gl.viewport).toHaveBeenCalledWith(0, 0, 64, 32);
    });

    test('is not given to custom layers in render', async () => {
        vi.spyOn(ImageRequest, 'getImage').mockResolvedValue({data: null});
        map = createMap({zoom: 14, style: {
            version: 8,
            sources: {dem: {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], tileSize: 256}},
            layers: [],
            terrain: {source: 'dem'}
        }});
        const render = vi.fn();
        await map.once('load');

        map.addLayer({id: 'custom', type: 'custom', render});
        await map.once('idle');

        expect(render).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({renderTerrainHeightMap: undefined}));
    });

    test('is not given to custom layers without terrain', async () => {
        const prerender = vi.fn();
        await map.once('load');

        map.addLayer({id: 'custom', type: 'custom', render: () => {}, prerender});
        await map.once('idle');

        expect(prerender).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({renderTerrainHeightMap: undefined}));
    });
});

describe('getTerrain', () => {
    test('returns null when not set', () => {
        const map = createMap();
        expect(map.getTerrain()).toBeNull();
    });
});

describe('getCameraTargetElevation', () => {
    test('Elevation is zero without terrain, and matches any given terrain', () => {
        expect(map.getCameraTargetElevation()).toBe(0);

        map.terrain = createTerrain();
        map.terrain = {
            ...createTerrain(),
            getElevationAndDEMStateForLngLat: () => ({elevation: 2000, demState: 'loaded'}),
        } as any as Terrain;
        map._camera.setTerrain(map.terrain);

        expect(map.getCameraTargetElevation()).toBe(2000);
    });
});

describe('Gesture end on terrain', () => {
    test('the center elevation after a drag is the rendered surface elevation, not the tile-zoom DEM sample', async () => {
        const map = createMap({interactive: true, clickTolerance: 4});
        await map.once('style.load');
        map.terrain = createTerrain();
        map.terrain = {
            ...createTerrain(),
            getElevationForLngLat: () => 400,
            getElevationAndDEMStateForLngLat: () => ({elevation: 400, demState: 'loaded'}),
        } as any as Terrain;
        map._camera.terrain = map.terrain;

        simulate.dragWithMove(map.getCanvas(), {x: 100, y: 100}, {x: 100, y: 150});
        map._renderTaskQueue.run();

        expect(map.getCenterElevation()).toBe(400);
    });

    test('the camera stays in place when a drag ends at pitch 85', async () => {
        const map = createMap({interactive: true, zoom: 11, maxPitch: 85, pitch: 85});
        await map.once('load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']});
        map.setTerrain({source: 'dem'});
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(400);

        simulate.mousedown(map.getCanvas(), {buttons: 1, button: 0, clientX: 100, clientY: 100});
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 100, clientY: 150});
        map.redraw();
        const probe = map.unproject([100, 150]);
        const probeAtRelease = map.project(probe);
        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 0, clientX: 100, clientY: 150});
        map.redraw();

        expect(map.project(probe).dist(probeAtRelease)).toBeLessThan(0.01);
    });
});

describe('Terrain changing under and around a gesture', () => {
    async function createMapOverTerrain(pitch: number): Promise<Map> {
        const map = createMap({interactive: true, zoom: 11, pitch});
        await map.once('load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']});
        map.setTerrain({source: 'dem'});
        return map;
    }

    function demTileLands(map: Map): void {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        map.getSource('dem').fire(new MapSourceDataEvent('data', {tile: {tileID}, coord: tileID}));
    }

    async function addWaitingDemSource(map: Map, id: string): Promise<WaitingDem> {
        map.addSource(id, {type: 'raster-dem', tiles: [`http://example.com/${id}/{z}/{x}/{y}.png`]});
        const source = map.getSource<RasterDEMTileSource>(id);
        await waitForMetadataEvent(source);
        const dem: WaitingDem = {source, tiles: []};
        vi.spyOn(source, 'loadTile').mockImplementation(function (tile: Tile) {
            return new Promise<void>(function (resolve) {
                dem.tiles.push({tile, resolve});
            });
        });
        return dem;
    }

    async function createMapWithWaitingDem(options: Partial<MapOptions>): Promise<{map: Map; dem: WaitingDem}> {
        const map = createMap({interactive: true, ...options});
        await map.once('load');
        return {map, dem: await addWaitingDemSource(map, 'dem')};
    }

    /** Loads the waiting tiles `lands` picks with a flat DEM at `elevation`, and resolves once each has fired its data event. */
    function landDemTiles(dem: WaitingDem, elevation: number, lands: (tile: Tile) => boolean): Promise<void> {
        const landing = dem.tiles.filter(entry => !entry.tile.aborted && lands(entry.tile));
        dem.tiles = dem.tiles.filter(entry => !landing.includes(entry));
        const landed = demTilesLanded(dem.source, landing.length);
        for (const {tile, resolve} of landing) {
            tile.dem = createDEM(() => elevation);
            tile.state = 'loaded';
            resolve();
        }
        return landed;
    }

    function demTilesLanded(source: RasterDEMTileSource, count: number): Promise<void> {
        return new Promise(function (resolve) {
            if (count === 0) {
                resolve();
                return;
            }
            source.on('data', function onTileData(e: MapSourceDataEvent) {
                if (!e.tile) return;
                count--;
                if (count === 0) {
                    source.off('data', onTileData);
                    resolve();
                }
            });
        });
    }

    function landAllDemTiles(dem: WaitingDem, elevation: number): Promise<void> {
        return landDemTiles(dem, elevation, () => true);
    }

    function landDemTilesAtZoom(dem: WaitingDem, elevation: number, zoom: number): Promise<void> {
        return landDemTiles(dem, elevation, tile => tile.tileID.canonical.z === zoom);
    }

    function landDemTilesAwayFrom(dem: WaitingDem, elevation: number, lngLat: LngLat): Promise<void> {
        return landDemTiles(dem, elevation, tile => !tileCovers(tile, lngLat));
    }

    function tileCovers(tile: Tile, lngLat: LngLat): boolean {
        const {x, y} = MercatorCoordinate.fromLngLat(lngLat);
        const {z, x: tileX, y: tileY} = tile.tileID.canonical;
        return Math.floor(x * (1 << z)) === tileX && Math.floor(y * (1 << z)) === tileY;
    }

    function renderFrameAt(map: Map, now: MockInstance<() => number>, time: number): void {
        now.mockReturnValue(time);
        map._renderTaskQueue.run();
    }

    function startPitchDragThatSwitchesTerrainOn(map: Map): void {
        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 150});
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 130});
        map._renderTaskQueue.run();
        map.setTerrain({source: 'dem'});
        map.redraw();
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 110});
        map._renderTaskQueue.run();
    }

    function startPitchDrag(map: Map): void {
        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 150});
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 130});
        map._renderTaskQueue.run();
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 110});
        map._renderTaskQueue.run();
    }

    afterEach(() => {
        useRealTimers();
        vi.restoreAllMocks();
    });

    test('a pitch drag that switches terrain on takes the DEM elevation when it lands while the pointer rests, and releases where it is', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});

        startPitchDragThatSwitchesTerrainOn(map);
        await landAllDemTiles(dem, 1000);
        expect(map.getCameraTargetElevation()).toBe(1000);

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 100, clientY: 110});
        map._renderTaskQueue.run();
        expect(map.getZoom()).toBeCloseTo(17, 6);
    });

    test('a pitch drag that switches terrain on takes the elevation of a coarser DEM tile drawn under the center while the tile under the center loads', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        const zoomOfACoarserDemTile = 5;
        startPitchDragThatSwitchesTerrainOn(map);
        await landDemTilesAtZoom(dem, 100, zoomOfACoarserDemTile);

        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 100});
        map._renderTaskQueue.run();

        expect(map.getCameraTargetElevation()).toBe(100);
    });

    test('a pitch drag that switches terrain on lowers the center elevation to a coarser DEM tile drawn below it while the tile under the center loads', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        const zoomOfACoarserDemTile = 5;
        startPitchDragThatSwitchesTerrainOn(map);
        await landDemTilesAtZoom(dem, -400, zoomOfACoarserDemTile);

        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 100});
        map._renderTaskQueue.run();

        expect(map.getCameraTargetElevation()).toBe(-400);
    });

    test('a pitch drag that switches terrain on keeps its zoom when it ends over a coarser DEM tile before the tile under the center loads', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        const zoomOfACoarserDemTile = 5;
        startPitchDragThatSwitchesTerrainOn(map);
        await landDemTilesAtZoom(dem, 1000, zoomOfACoarserDemTile);

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 100, clientY: 110});
        map._renderTaskQueue.run();

        expect(map.getZoom()).toBeCloseTo(17, 6);
    });

    test('a pitch drag that switches terrain on takes the DEM elevation of the tile under the center when it lands after a frame drew a coarser tile', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        const zoomOfACoarserDemTile = 5;
        const zoomOfTheDrawnDemTiles = 15;
        startPitchDragThatSwitchesTerrainOn(map);
        await landDemTilesAtZoom(dem, 1000, zoomOfACoarserDemTile);
        map.redraw();
        await landDemTilesAtZoom(dem, 500, zoomOfTheDrawnDemTiles);

        expect(map.getCameraTargetElevation()).toBe(500);
    });

    test('a drag that switches terrain on takes the DEM elevation once the center moves over a tile that has landed, and holds it when the last tile lands lower', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        simulate.mousedown(map.getCanvas(), {buttons: 1, button: 0, clientX: 100, clientY: 100});
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 105, clientY: 105});
        map._renderTaskQueue.run();
        map.setTerrain({source: 'dem'});
        map.redraw();
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 110, clientY: 110});
        map._renderTaskQueue.run();
        await landDemTilesAwayFrom(dem, 1000, map.getCenter());

        simulate.mousemove(window.document.body, {buttons: 1, clientX: 40, clientY: 40});
        map._renderTaskQueue.run();
        expect(map.getCameraTargetElevation()).toBe(1000);

        await landAllDemTiles(dem, 500);
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 150, clientY: 150});
        map._renderTaskQueue.run();
        expect(map.getCameraTargetElevation()).toBe(1000);
    });

    test('a drag over terrain that starts before its DEM lands keeps the ground under the pointer once the DEM lands', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        map.setTerrain({source: 'dem'});
        map.redraw();
        simulate.mousedown(map.getCanvas(), {buttons: 1, button: 0, clientX: 60, clientY: 100});
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 70, clientY: 100});
        map._renderTaskQueue.run();
        await landAllDemTiles(dem, 1000);
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 80, clientY: 100});
        map._renderTaskQueue.run();
        const groundUnderThePointer = map.unproject([80, 100]);

        simulate.mousemove(window.document.body, {buttons: 1, clientX: 90, clientY: 100});
        map._renderTaskQueue.run();

        expect(map.project(groundUnderThePointer).x).toBeCloseTo(90, 0);
    });

    test('a drag over terrain that starts before its DEM lands keeps the ground under the pointer once the DEM lands below sea level', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 14, pitch: 0});
        map.setTerrain({source: 'dem'});
        map.redraw();
        simulate.mousedown(map.getCanvas(), {buttons: 1, button: 0, clientX: 60, clientY: 100});
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 70, clientY: 100});
        map._renderTaskQueue.run();
        await landAllDemTiles(dem, -400);
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 80, clientY: 100});
        map._renderTaskQueue.run();
        const groundUnderThePointer = map.unproject([80, 100]);

        simulate.mousemove(window.document.body, {buttons: 1, clientX: 90, clientY: 100});
        map._renderTaskQueue.run();

        expect(map.project(groundUnderThePointer).x).toBeCloseTo(90, 0);
    });

    test('a pitch drag that switches terrain on and ends before the DEM lands takes it during its inertia', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);

        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 150});
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 145});
        renderFrameAt(map, now, 16);
        map.setTerrain({source: 'dem'});
        map.redraw();
        for (let move = 1; move <= 10; move++) {
            simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 145 - 5 * move});
            renderFrameAt(map, now, 16 + 16 * move);
        }
        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 100, clientY: 95});
        renderFrameAt(map, now, 192);
        await landAllDemTiles(dem, 1000);
        renderFrameAt(map, now, 256);

        expect(map.isMoving()).toBe(true);
        expect(map.getCameraTargetElevation()).toBe(1000);
    });

    test('a flyTo with freezeElevation takes the DEM elevation once it lands under the center', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 30});
        map.setTerrain({source: 'dem'});
        map.redraw();
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);

        map.flyTo({center: [0.001, 0], duration: 1000, freezeElevation: true, easing: k => k});
        await landAllDemTiles(dem, 1000);
        now.mockReturnValue(500);
        map.redraw();

        expect(map.getCameraTargetElevation()).toBe(1000);
    });

    test('a drag that starts before the DEM lands keeps its zoom when it ends over a tile whose DEM has not landed', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0, center: [0.0005, -0.0001]});
        map.setTerrain({source: 'dem'});
        map.redraw();
        const whereTheDragEnds = new LngLat(0.0005, 0.0003);
        simulate.mousedown(map.getCanvas(), {buttons: 1, button: 0, clientX: 100, clientY: 60});
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 100, clientY: 64});
        map._renderTaskQueue.run();
        await landDemTilesAwayFrom(dem, 50, whereTheDragEnds);
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 100, clientY: 125});
        map._renderTaskQueue.run();

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 0, clientX: 100, clientY: 125});
        map._renderTaskQueue.run();

        expect(map.getZoom()).toBeCloseTo(17, 6);
    });

    test('a drag over loaded terrain that switches off and on keeps its zoom when it ends over a tile whose DEM has not landed again', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0, center: [0.0005, -0.0001]});
        map.setTerrain({source: 'dem'});
        map.redraw();
        await landAllDemTiles(dem, 1000);
        map.redraw();
        const whereTheDragEnds = new LngLat(0.0005, 0.0003);
        simulate.mousedown(map.getCanvas(), {buttons: 1, button: 0, clientX: 100, clientY: 60});
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 100, clientY: 64});
        map._renderTaskQueue.run();
        map.setTerrain(null);
        map.redraw();
        map.setTerrain({source: 'dem'});
        map.redraw();
        await landDemTilesAwayFrom(dem, 50, whereTheDragEnds);
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 100, clientY: 125});
        map._renderTaskQueue.run();

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 0, clientX: 100, clientY: 125});
        map._renderTaskQueue.run();

        expect(map.getZoom()).toBeCloseTo(17, 6);
    });

    test('an easeTo with freezeElevation that takes the DEM keeps the camera out of the terrain when it ends over a tile whose DEM has not landed', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 30, center: [0.0005, -0.0012]});
        map.setTerrain({source: 'dem'});
        map.redraw();
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        map.easeTo({center: [0.0005, 0.0005], duration: 1000, freezeElevation: true, easing: k => k});
        now.mockReturnValue(100);
        map.redraw();
        await landDemTilesAwayFrom(dem, 1000, new LngLat(0.0005, 0.0005));
        now.mockReturnValue(200);
        map.redraw();

        now.mockReturnValue(1000);
        map.redraw();

        expect(getCameraMath(map._camera.projectedCamera).getCameraAltitude(map._camera.projectedCamera)).toBeGreaterThanOrEqual(1000);
    });

    test('a pitch drag with the center not clamped to the ground keeps the center elevation when the terrain switches off before it ends', async () => {
        const {map} = await createMapWithWaitingDem({zoom: 17, pitch: 0, centerClampedToGround: false});
        map.setTerrain({source: 'dem'});
        map.redraw();
        map.setCenterElevation(3000);
        startPitchDrag(map);
        map.setTerrain(null);
        map.redraw();

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 100, clientY: 110});
        map._renderTaskQueue.run();

        expect(map.getCameraTargetElevation()).toBe(3000);
    });

    test('an easeTo with freezeElevation stopped after the DEM lands and before its next frame ends at its zoom', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 30});
        map.setTerrain({source: 'dem'});
        map.redraw();
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        map.easeTo({center: [0.001, 0], duration: 1000, freezeElevation: true, easing: k => k});
        now.mockReturnValue(100);
        map.redraw();
        await landAllDemTiles(dem, 1000);

        map.stop();

        expect(map.getZoom()).toBeCloseTo(17, 6);
    });

    test('an easeTo after an easeTo with freezeElevation that ended with the terrain switched off does not jump to the DEM elevation when it lands', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        map.setTerrain({source: 'dem'});
        map.redraw();
        map.easeTo({center: [0.0001, 0], duration: 1000, freezeElevation: true, easing: k => k});
        map.setTerrain(null);
        now.mockReturnValue(1000);
        map.redraw();
        map.setTerrain({source: 'dem'});
        map.redraw();

        map.easeTo({center: [0.001, 0], duration: 1000, easing: k => k});
        await landAllDemTiles(dem, 100);
        now.mockReturnValue(1100);
        map.redraw();

        expect(map.getCameraTargetElevation()).toBe(0);
    });

    test('a pitch drag over loaded terrain puts the center on the flat terrain drawn after the terrain switches off and on, until its DEM lands again', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        map.setTerrain({source: 'dem'});
        map.redraw();
        await landAllDemTiles(dem, 1000);
        map.redraw();
        startPitchDrag(map);
        map.setTerrain(null);
        map.redraw();
        map.setTerrain({source: 'dem'});
        map.redraw();

        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 100});
        map._renderTaskQueue.run();

        expect(map.getCameraTargetElevation()).toBe(0);
    });

    test('a pitch drag over loaded terrain takes the DEM elevation that lands after the terrain switches off and on', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        map.setTerrain({source: 'dem'});
        map.redraw();
        await landAllDemTiles(dem, 1000);
        map.redraw();
        startPitchDrag(map);
        map.setTerrain(null);
        map.redraw();
        map.setTerrain({source: 'dem'});
        map.redraw();
        await landAllDemTiles(dem, 500);

        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 100});
        map._renderTaskQueue.run();

        expect(map.getCameraTargetElevation()).toBe(500);
    });

    test('a pitch drag over loaded terrain keeps pitching from where it is when the terrain switches off and on', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        map.setTerrain({source: 'dem'});
        map.redraw();
        await landAllDemTiles(dem, 1000);
        map.redraw();
        startPitchDrag(map);
        map.setTerrain(null);
        map.redraw();
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 90});
        map._renderTaskQueue.run();
        map.setTerrain({source: 'dem'});
        map.redraw();

        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 70});
        map._renderTaskQueue.run();

        expect(map.getPitch()).toBeCloseTo(40, 6);
    });

    test('a pitch drag over loaded terrain moves with the center at sea level once the terrain switches off', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        map.setTerrain({source: 'dem'});
        map.redraw();
        await landAllDemTiles(dem, 1000);
        map.redraw();
        startPitchDrag(map);
        map.setTerrain(null);
        const elevationOnMove = vi.fn(() => map.getCameraTargetElevation());
        map.on('move', elevationOnMove);

        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 90});
        map._renderTaskQueue.run();

        expect(elevationOnMove).toHaveReturnedWith(0);
        expect(elevationOnMove).not.toHaveReturnedWith(1000);
    });

    test('a DEM landing at rest puts the center onto the terrain without asking transformCameraUpdate', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        map.setTerrain({source: 'dem'});
        map.redraw();
        const transformCameraUpdate = vi.fn().mockReturnValue({});
        map.setTransformCameraUpdate(transformCameraUpdate);

        await landAllDemTiles(dem, 1000);

        expect(map.getCameraTargetElevation()).toBe(1000);
        expect(transformCameraUpdate).not.toHaveBeenCalled();
    });

    test('a pitch drag that switches terrain on takes the DEM elevation of another DEM source the terrain switches to when it lands', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        const otherDem = await addWaitingDemSource(map, 'otherDem');
        startPitchDragThatSwitchesTerrainOn(map);
        await landAllDemTiles(dem, 1000);
        map.setTerrain({source: 'otherDem'});
        map.redraw();

        await landAllDemTiles(otherDem, 500);

        expect(map.getCameraTargetElevation()).toBe(500);
    });

    test('a pitch drag that switches terrain on keeps its zoom when the field of view changes and the terrain switches to another DEM source after the DEM landed', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        await addWaitingDemSource(map, 'otherDem');
        startPitchDragThatSwitchesTerrainOn(map);
        await landAllDemTiles(dem, 1000);
        map.setVerticalFieldOfView(40);
        map.setTerrain({source: 'otherDem'});

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 100, clientY: 110});
        map._renderTaskQueue.run();

        expect(map.getZoom()).toBeCloseTo(17, 6);
    });

    test('a pitch drag that switches terrain on takes the elevation of the DEM tiles the terrain loads after it switches off and on while a hillshade layer draws from its DEM source', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        const zoomOfDemTilesTheHillshadeDraws = 17;
        map.addLayer({id: 'hillshade', type: 'hillshade', source: 'dem'});
        startPitchDragThatSwitchesTerrainOn(map);
        await landAllDemTiles(dem, 1000);
        map.setTerrain(null);
        map.redraw();
        map.setTerrain({source: 'dem'});
        map.redraw();
        await landDemTilesAtZoom(dem, 1010, zoomOfDemTilesTheHillshadeDraws);
        await landAllDemTiles(dem, 500);

        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 100});
        map._renderTaskQueue.run();

        expect(map.getCameraTargetElevation()).toBe(500);
    });

    test('a pitch drag that switches terrain on keeps the elevation it took when the terrain exaggeration changes', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        startPitchDragThatSwitchesTerrainOn(map);
        await landAllDemTiles(dem, 1000);
        map.setTerrain({source: 'dem', exaggeration: 1.1});
        map.redraw();

        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 100});
        map._renderTaskQueue.run();

        expect(map.getCameraTargetElevation()).toBe(1000);
    });

    test('a pitch drag that switches terrain on keeps the elevation it took once the center is not clamped to the ground when the terrain switches off and on', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        startPitchDragThatSwitchesTerrainOn(map);
        await landAllDemTiles(dem, 1000);
        map.setCenterClampedToGround(false);
        map.setTerrain(null);
        map.redraw();
        map.setTerrain({source: 'dem'});

        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 100});
        map._renderTaskQueue.run();

        expect(map.getCameraTargetElevation()).toBe(1000);
    });

    test('an easeTo after a pitch drag that switches terrain on does not jump to the DEM elevation when the terrain switches off and on during it and the DEM lands', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 17, pitch: 0});
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        startPitchDragThatSwitchesTerrainOn(map);
        await landAllDemTiles(dem, 1000);
        now.mockReturnValue(1000);
        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 100, clientY: 110});
        map._renderTaskQueue.run();
        map.easeTo({center: [0.001, 0.001], duration: 1000, easing: k => k});
        map.setTerrain(null);
        map.redraw();
        map.setTerrain({source: 'dem'});
        map.redraw();

        await landAllDemTiles(dem, 500);

        expect(map.getCameraTargetElevation()).toBe(1000);
    });

    test('an easeTo with freezeElevation that starts before the DEM lands ends at its zoom when the style reloads with the same terrain source after the DEM landed', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 15, pitch: 40});
        map.setTerrain({source: 'dem'});
        map.redraw();
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        map.easeTo({center: [0.002, 0.001], zoom: 16, pitch: 50, duration: 1000, freezeElevation: true, easing: k => k});
        now.mockReturnValue(200);
        map.redraw();
        await landAllDemTiles(dem, 1000);
        map.setStyle({version: 8, sources: {dem: {type: 'raster-dem', tiles: ['http://example.com/dem/{z}/{x}/{y}.png']}}, layers: [], terrain: {source: 'dem'}}, {diff: false});
        await map.once('style.load');

        now.mockReturnValue(1000);
        map.redraw();

        expect(map.getZoom()).toBeCloseTo(16, 6);
    });

    test('an easeTo with freezeElevation that starts before the DEM lands takes the DEM elevation of another DEM source the terrain switches to after a field of view change', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 15, pitch: 40});
        const otherDem = await addWaitingDemSource(map, 'otherDem');
        map.setTerrain({source: 'dem'});
        map.redraw();
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        map.easeTo({center: [0.002, 0.001], zoom: 16, pitch: 50, duration: 1000, freezeElevation: true, easing: k => k});
        now.mockReturnValue(200);
        map.redraw();
        await landAllDemTiles(dem, 1000);
        map.setVerticalFieldOfView(40);
        map.setTerrain({source: 'otherDem'});
        map.redraw();
        await landAllDemTiles(otherDem, 500);

        now.mockReturnValue(300);
        map.redraw();

        expect(map.getCameraTargetElevation()).toBe(500);
    });

    test('a rotate drag holds the center elevation until it ends and turns the same bearing per pixel while the terrain under the center rises', async () => {
        const map = await createMapOverTerrain(60);
        const terrainElevation = vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(0);

        const bearingAtStart = map.getBearing();
        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 40, clientY: 180});
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 50, clientY: 180});
        map._renderTaskQueue.run();
        const bearingAfterFirstMove = map.getBearing();
        terrainElevation.mockReturnValue(3000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(0);
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 60, clientY: 180});
        map._renderTaskQueue.run();
        const bearingAfterSecondMove = map.getBearing();
        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 60, clientY: 180});
        map._renderTaskQueue.run();

        expect(bearingAfterSecondMove - bearingAfterFirstMove).toBeCloseTo(bearingAfterFirstMove - bearingAtStart, 5);
        expect(map.getCameraTargetElevation()).toBe(3000);
    });

    test('a pan drag over terrain holds the center elevation until it ends', async () => {
        const map = await createMapOverTerrain(0);
        vi.spyOn(timeControl, 'now').mockReturnValue(0);
        const terrainElevation = vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(0);

        simulate.mousedown(map.getCanvas(), {buttons: 1, button: 0, clientX: 100, clientY: 100});
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 120, clientY: 110});
        map.redraw();
        terrainElevation.mockReturnValue(3000);
        map.redraw();
        const elevationDuringDrag = map.getCameraTargetElevation();
        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 0, clientX: 120, clientY: 110});
        map.redraw();

        expect(elevationDuringDrag).toBe(0);
        expect(map.getCameraTargetElevation()).toBe(3000);
    });

    test('a pan drag over terrain on a globe holds the center elevation until it ends', async () => {
        const map = await createMapOverTerrain(0);
        map.setProjection({type: 'globe'});
        vi.spyOn(timeControl, 'now').mockReturnValue(0);
        const terrainElevation = vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(0);

        simulate.mousedown(map.getCanvas(), {buttons: 1, button: 0, clientX: 100, clientY: 100});
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 120, clientY: 110});
        map.redraw();
        terrainElevation.mockReturnValue(3000);
        map.redraw();
        const elevationDuringDrag = map.getCameraTargetElevation();
        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 0, clientX: 120, clientY: 110});
        map.redraw();

        expect(elevationDuringDrag).toBe(0);
        expect(map.getCameraTargetElevation()).toBe(3000);
    });

    test('a drag around the pointer holds the center elevation until it ends', async () => {
        const map = await createMapOverTerrain(60);
        map.dragRotate.enable({around: 'pointer'});
        const terrainElevation = vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(0);

        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 40, clientY: 180});
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 50, clientY: 180});
        map.redraw();
        terrainElevation.mockReturnValue(3000);
        map.redraw();
        const elevationDuringDrag = map.getCameraTargetElevation();
        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 50, clientY: 180});
        map.redraw();

        expect(elevationDuringDrag).toBe(0);
        expect(map.getCameraTargetElevation()).toBe(3000);
    });

    test('a DEM tile landing while a pan drag is in flight leaves the camera where the drag put it, and the release re-solves the zoom onto the new terrain without moving it', async () => {
        const map = await createMapOverTerrain(0);
        const terrainElevation = vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(0);

        simulate.mousedown(map.getCanvas(), {buttons: 1, button: 0, clientX: 100, clientY: 150});
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 110, clientY: 150});
        map._renderTaskQueue.run();
        terrainElevation.mockReturnValue(1000);
        demTileLands(map);
        expect(map.getCameraTargetElevation()).toBe(0);
        expect(map.getZoom()).toBe(11);

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 0, clientX: 110, clientY: 150});
        map._renderTaskQueue.run();
        expect(map.getCameraTargetElevation()).toBe(1000);
        expect(map.getZoom()).toBeCloseTo(11.131812, 5);
    });

    test('after easeTo or flyTo the center elevation follows the terrain again on the next frame', async () => {
        const map = await createMapOverTerrain(0);
        const terrainElevation = vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(0);

        map.easeTo({center: [2, 2], zoom: 12, duration: 0});
        terrainElevation.mockReturnValue(2000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(2000);
        expect(map.getZoom()).toBe(12);

        map.flyTo({center: [3, 3], zoom: 13, animate: false});
        terrainElevation.mockReturnValue(3000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(3000);
        expect(map.getZoom()).toBe(13);
    });

    test('the gesture after terrain changes at rest starts from the camera as rendered, after a click, a DEM tile landing and the per-frame clamp moving it further', async () => {
        const map = await createMapOverTerrain(0);
        const terrainElevation = vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(0);

        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 150});
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 110, clientY: 150});
        map._renderTaskQueue.run();
        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 110, clientY: 150});
        map._renderTaskQueue.run();
        simulate.mousedown(map.getCanvas(), {buttons: 1, button: 0, clientX: 110, clientY: 150});
        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 0, clientX: 110, clientY: 150});
        map._renderTaskQueue.run();
        terrainElevation.mockReturnValue(1000);
        demTileLands(map);
        expect(map.getCameraTargetElevation()).toBe(1000);
        terrainElevation.mockReturnValue(1500);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(1500);

        simulate.mousedown(map.getCanvas(), {buttons: 1, button: 0, clientX: 100, clientY: 150});
        simulate.mousemove(window.document.body, {buttons: 1, clientX: 110, clientY: 150});
        map._renderTaskQueue.run();

        expect(map.getCameraTargetElevation()).toBe(1500);
    });

    test('easeTo after a pitch limit change starts from the camera as rendered, after a DEM tile landing', async () => {
        const map = await createMapOverTerrain(60);
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        const terrainElevation = vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(0);

        map.setMaxPitch(70);
        terrainElevation.mockReturnValue(1000);
        demTileLands(map);
        map.easeTo({center: [1, 1], duration: 1000, easing: k => k});
        now.mockReturnValue(500);
        map.redraw();

        expect(map.getCameraTargetElevation()).toBe(1000);
    });

    test('easeTo and flyTo ease the center elevation to the terrain under the destination, and the frame after the animation leaves it there', async () => {
        const map = await createMapOverTerrain(60);
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockImplementation((lnglat: LngLat) => lnglat.lat > 2.5 ? 3000 : lnglat.lat > 0.5 ? 1000 : 0);

        map.easeTo({center: [1, 1], zoom: 12, duration: 1000, easing: k => k});
        now.mockReturnValue(500);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(500);
        now.mockReturnValue(1000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(1000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(1000);

        map.flyTo({center: [3, 3], zoom: 13, duration: 1000, easing: k => k});
        now.mockReturnValue(1500);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(2000);
        now.mockReturnValue(2000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(3000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(3000);
    });

    test('jumpTo keeps the center elevation while no DEM data covers the new center, and moves the camera once its DEM lands', async () => {
        const map = await createMapOverTerrain(60);
        const startElevation = 3750;
        const elevationForWantOfDem = 0;
        const landedElevation = 4800;
        const terrainElevation = vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(startElevation);
        map.redraw();
        terrainElevation.mockReturnValue(elevationForWantOfDem);

        map.jumpTo({center: [1, 1]});
        map.redraw();
        expect(map.getCenterElevation()).toBe(startElevation);
        demTileLands(map);
        expect(map.getCenterElevation()).toBe(startElevation);

        terrainElevation.mockReturnValue(landedElevation);
        demTileLands(map);
        expect(map.getCenterElevation()).toBe(landedElevation);
    });

    test('jumpTo puts the center at sea level when the new center lies outside the DEM source bounds', async () => {
        const map = createMap({interactive: true, zoom: 11, pitch: 60});
        await map.once('load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], bounds: [-1, -1, 0.5, 0.5]});
        await waitForMetadataEvent(map.getSource<RasterDEMTileSource>('dem'));
        map.setTerrain({source: 'dem'});
        const startElevation = 3750;
        const elevationOutsideTheDem = 0;
        const terrainElevation = vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(startElevation);
        map.redraw();
        terrainElevation.mockReturnValue(elevationOutsideTheDem);

        map.jumpTo({center: [1, 1]});
        map.redraw();

        expect(map.getCenterElevation()).toBe(elevationOutsideTheDem);
    });

    test('jumpTo puts the center at sea level when the map is zoomed out below the DEM source minzoom', async () => {
        const map = createMap({interactive: true, zoom: 5, pitch: 60});
        await map.once('load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], minzoom: 8});
        await waitForMetadataEvent(map.getSource<RasterDEMTileSource>('dem'));
        map.setTerrain({source: 'dem'});
        const startElevation = 3750;
        const elevationWithoutDem = 0;
        const terrainElevation = vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(startElevation);
        map.redraw();
        terrainElevation.mockReturnValue(elevationWithoutDem);

        map.jumpTo({center: [1, 1]});
        map.redraw();

        expect(map.getCenterElevation()).toBe(elevationWithoutDem);
    });

    test('easeTo keeps the center elevation while no DEM data covers the destination', async () => {
        const map = await createMapOverTerrain(60);
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        const startElevation = 1000;
        const elevationForWantOfDem = 0;
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockImplementation((lnglat: LngLat) => lnglat.lat > 0.5 ? elevationForWantOfDem : startElevation);
        map.redraw();

        map.easeTo({center: [1, 1], duration: 1000, easing: k => k});
        now.mockReturnValue(500);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(startElevation);
        now.mockReturnValue(1000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(startElevation);
    });

    test('flyTo keeps the center elevation while no DEM data covers the destination', async () => {
        const map = await createMapOverTerrain(60);
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        const startElevation = 1000;
        const elevationForWantOfDem = 0;
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockImplementation((lnglat: LngLat) => lnglat.lat > 0.5 ? elevationForWantOfDem : startElevation);
        map.redraw();

        map.flyTo({center: [1, 1], duration: 1000, easing: k => k});
        now.mockReturnValue(500);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(startElevation);
        now.mockReturnValue(1000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(startElevation);
    });

    test('easeTo leaves the center elevation alone when the center is not clamped to the ground', async () => {
        const map = await createMapOverTerrain(60);
        map.setCenterClampedToGround(false);
        map.setCenterElevation(1500);
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(1000);

        map.easeTo({center: [1, 1], duration: 1000});
        now.mockReturnValue(1000);
        map.redraw();

        expect(map.getCenterElevation()).toBe(1500);
    });

    test('flyTo leaves the center elevation alone when the center is not clamped to the ground', async () => {
        const map = await createMapOverTerrain(60);
        map.setCenterClampedToGround(false);
        map.setCenterElevation(1500);
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(1000);

        map.flyTo({center: [1, 1], duration: 1000});
        now.mockReturnValue(1000);
        map.redraw();

        expect(map.getCenterElevation()).toBe(1500);
    });

    test('jumpTo leaves the center elevation alone when the center is not clamped to the ground', async () => {
        const map = await createMapOverTerrain(60);
        map.setCenterClampedToGround(false);
        map.setCenterElevation(1500);
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(1000);

        map.jumpTo({center: [1, 1]});

        expect(map.getCenterElevation()).toBe(1500);
    });

    test('a DEM minimum below sea level does not keep the map rendering when the center is not clamped to the ground', async () => {
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        const map = await createMapOverTerrain(60);
        map.setCenterClampedToGround(false);
        vi.spyOn(map.terrain, 'getMinTileElevationForLngLatZoom').mockReturnValue(-455.5);
        const frameLength = 16;
        const settleFrames = 110;
        const watchedFrames = 20;
        for (let frame = 0; frame < settleFrames; frame++) {
            now.mockReturnValue(frame * frameLength);
            map.redraw();
        }
        const repaint = vi.spyOn(map, 'triggerRepaint');

        for (let frame = settleFrames; frame < settleFrames + watchedFrames; frame++) {
            now.mockReturnValue(frame * frameLength);
            map.redraw();
        }

        expect(repaint).not.toHaveBeenCalled();
    });

    test('easeTo around a point, as a double-click zoom does, eases the center elevation to the terrain under the center it ends on', async () => {
        const map = await createMapOverTerrain(60);
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockImplementation((lnglat: LngLat) => lnglat.lat > 0.75 ? 2000 : lnglat.lat > 0.25 ? 1000 : 0);

        map.easeTo({zoom: 12, around: [1, 1], duration: 1000, easing: k => k});
        now.mockReturnValue(500);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(500);
        now.mockReturnValue(1000);
        map.redraw();
        expect(map.getCenter().lat).toBeCloseTo(0.5, 3);
        expect(map.getCameraTargetElevation()).toBe(1000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(1000);
    });

    test('easeTo and flyTo with an offset, each turning the bearing, ease the center elevation to the terrain under the center, not under the offset point', async () => {
        const map = await createMapOverTerrain(60);
        const now = vi.spyOn(timeControl, 'now').mockReturnValue(0);
        const terrainElevation = vi.spyOn(map.terrain, 'getElevationForLngLat');
        const offsetBelowCenter: [number, number] = [0, 100];

        terrainElevation.mockImplementation((lnglat: LngLat) => lnglat.lng > 1.01 ? 1000 : lnglat.lat > 0.5 ? 500 : 0);
        map.easeTo({center: [1, 1], zoom: 12, bearing: 90, offset: offsetBelowCenter, duration: 1000, easing: k => k});
        now.mockReturnValue(900);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(900);
        now.mockReturnValue(1000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(1000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(1000);

        terrainElevation.mockImplementation((lnglat: LngLat) => lnglat.lat > 2.995 ? 2000 : lnglat.lat > 2.5 ? 3000 : 1000);
        map.flyTo({center: [3, 3], zoom: 13, bearing: 180, offset: offsetBelowCenter, duration: 1000, easing: k => k});
        now.mockReturnValue(1900);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(2800);
        now.mockReturnValue(2000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(3000);
        map.redraw();
        expect(map.getCameraTargetElevation()).toBe(3000);
    });
    type TerrainHeight = (lng: number, lat: number) => number;
    const frameMs = 1000 / 60;
    const metersPerDegree = 2 * Math.PI * earthRadius / 360;
    const wheelNotch = 25 * simulate.magicWheelZoomDelta;
    const framesOfTheWheelEasing = 13;
    const framesUntilTheZoomEnds = 15;
    const framesPerWheelNotch = 4;
    const movesPerDrag = 40;
    function cameraMove(from: [number, number, number], to: [number, number, number]): number {
        return Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    }

    function cameraPosition(map: Map): [number, number, number] {
        const {lng, lat} = getCameraMath(map._camera.projectedCamera).getCameraLngLat(map._camera.projectedCamera, map._camera.context.worldCoordinateHelper);
        return [lng * metersPerDegree, lat * metersPerDegree, getCameraMath(map._camera.projectedCamera).getCameraAltitude(map._camera.projectedCamera)];
    }

    function renderFrames(frame: () => void, count: number): void {
        for (let i = 0; i < count; i++) frame();
    }

    /** Scrolls the wheel by `deltaY` at `point` `notches` times, {@link framesPerWheelNotch} frames after each, and returns how far the camera moved in each frame. */
    function wheelNotches(map: Map, frame: () => void, deltaY: number, point: [number, number], notches: number): number[] {
        const moves: number[] = [];
        simulate.wheelNotches(map.getCanvas(), deltaY, point, notches, () => moves.push(...cameraMovesOverFrames(map, frame, framesPerWheelNotch)));
        return moves;
    }

    /** Renders `count` frames and returns how far the camera moved in each. */
    function cameraMovesOverFrames(map: Map, frame: () => void, count: number): number[] {
        const moves: number[] = [];
        for (let i = 0; i < count; i++) {
            const before = cameraPosition(map);
            frame();
            moves.push(cameraMove(before, cameraPosition(map)));
        }
        return moves;
    }

    /** Renders `count` frames and returns how far south the camera moved in each; negative is north. */
    function southwardCameraMovesOverFrames(map: Map, frame: () => void, count: number): number[] {
        const moves: number[] = [];
        for (let i = 0; i < count; i++) {
            const before = cameraPosition(map);
            frame();
            moves.push(before[1] - cameraPosition(map)[1]);
        }
        return moves;
    }

    function createMapOverFlatTerrain(options: Partial<MapOptions>, elevation: number): Promise<{map: Map; frame: () => void}> {
        return createMapOverShapedTerrain(options, () => elevation, elevation, elevation);
    }

    async function createMapOverShapedTerrain(options: Partial<MapOptions>, height: TerrainHeight, min: number, max: number): Promise<{map: Map; frame: () => void}> {
        const timeControlNow = vi.spyOn(timeControl, 'now');
        let now = 1555555555555;
        timeControlNow.mockReturnValue(now);
        const map = createMap({interactive: true, ...options});
        await map.once('load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']});
        map.setTerrain({source: 'dem'});
        setTerrainHeight(map, height, min, max);
        map.redraw();
        vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
        return {map, frame: () => {
            now += frameMs;
            timeControlNow.mockReturnValue(now);
            vi.advanceTimersByTime(frameMs);
            map.redraw();
        }};
    }

    /**
     * Leaves the fake timers {@link createMapOverShapedTerrain} turns on, running what is pending on them first.
     *
     * jsdom schedules every animation frame on a single `setTimeout`, and while one is pending it schedules no other.
     * A frame left pending on a fake clock that is then dropped stops every later frame in the file, `load` among them.
     */
    function useRealTimers(): void {
        if (vi.isFakeTimers()) vi.runAllTimers();
        vi.useRealTimers();
    }

    async function createMapUnderATerrainFloorAt20000Meters(options: Partial<MapOptions>): Promise<Map> {
        const map = createMap({interactive: true, zoom: 11, pitch: 45, maxPitch: 85, ...options});
        await map.once('load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']});
        map.setTerrain({source: 'dem'});
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockReturnValue(0);
        vi.spyOn(map.terrain, 'getElevationForLngLatZoom').mockReturnValue(20000);
        vi.spyOn(map.terrain, 'getDrawnSurface').mockReturnValue(createDrawnSurface(() => 20000, 20000, 20000));
        map.redraw();
        return map;
    }

    function lowestNearPlaneAltitude(map: Map): number {
        return Math.min(...getCameraMath(map._camera.projectedCamera).getCameraFrustum(map._camera.projectedCamera).points.slice(0, 4).map(corner => corner[2]));
    }

    function setTerrainHeight(map: Map, height: TerrainHeight, min: number, max: number): void {
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockImplementation(lngLat => height(lngLat.lng, lngLat.lat));
        vi.spyOn(map.terrain, 'getElevationForLngLatZoom').mockImplementation(lngLat => height(lngLat.lng, lngLat.lat));
        vi.spyOn(map.terrain, 'getDrawnSurface').mockReturnValue(createDrawnSurface(height, min, max));
    }

    test('a pitch drag that would put the camera into the terrain lifts the center, and the camera with it, and keeps the pitch', async () => {
        const map = await createMapUnderATerrainFloorAt20000Meters({});

        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 150});
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 100});
        map._renderTaskQueue.run();
        expect(map.getPitch()).toBe(70);
        expect(map.getCameraTargetElevation()).toBeCloseTo(16183.0, 1);
        expect(lowestNearPlaneAltitude(map)).toBeCloseTo(20000, 0);

        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 80});
        map._renderTaskQueue.run();
        expect(map.getPitch()).toBe(80);
        expect(lowestNearPlaneAltitude(map)).toBeCloseTo(20000, 0);
        const cameraAltitude = getCameraMath(map._camera.projectedCamera).getCameraAltitude(map._camera.projectedCamera);

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 100, clientY: 80});
        map._renderTaskQueue.run();
        expect(map.getPitch()).toBeCloseTo(80, 0);
        expect(getCameraMath(map._camera.projectedCamera).getCameraAltitude(map._camera.projectedCamera)).toBeGreaterThanOrEqual(cameraAltitude);
        expect(lowestNearPlaneAltitude(map)).toBeCloseTo(20000, -1);
    });

    test('a pitch drag lifted out of the terrain keeps the elevation the DEM lands under the center once that puts the camera clear', async () => {
        const {map, dem} = await createMapWithWaitingDem({zoom: 11, pitch: 45, maxPitch: 85});
        map.setTerrain({source: 'dem'});
        const center = MercatorCoordinate.fromLngLat(map.getCenter());
        const drawnAroundTheCenter = createDrawnSurface(() => 20000, 20000, 20000);
        const drawnSurface = vi.spyOn(map.terrain, 'getDrawnSurface').mockReturnValue({
            ...drawnAroundTheCenter,
            sampleAt: (worldX, worldY, wraps) => Math.hypot(worldX - center.x, worldY - center.y) < 1e-9
                ? {covered: true, demLoaded: false, ownDem: false, elevation: 0}
                : drawnAroundTheCenter.sampleAt(worldX, worldY, wraps)
        });
        map.redraw();
        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 150});
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 100});
        map._renderTaskQueue.run();
        expect(lowestNearPlaneAltitude(map)).toBeCloseTo(20000, 0);

        await landAllDemTiles(dem, 25000);
        drawnSurface.mockRestore();
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 90});
        map._renderTaskQueue.run();

        expect(map.getCameraTargetElevation()).toBe(25000);
    });

    test('a pitch drag that brings a narrow ridge under the middle of the near clipping plane lifts the plane over the ridge', async () => {
        const {map, frame} = await createMapOverFlatTerrain({zoom: 12, pitch: 55, maxPitch: 85}, 0);
        const atTheDragsEnd = projectCamera(setPitch(map._camera.renderedState, 60), map._camera.context);
        const corners = getCameraMath(atTheDragsEnd).getCameraFrustum(atTheDragsEnd).points.slice(0, 4);
        const middle = new MercatorCoordinate(corners.reduce((sum, c) => sum + c[0], 0) / 4, corners.reduce((sum, c) => sum + c[1], 0) / 4).toLngLat();
        const middleAltitude = corners.reduce((sum, c) => sum + c[2], 0) / 4;
        const ridgeAboveTheMiddle = 8;
        const halfWidthInDegrees = 10 / metersPerDegree;
        setTerrainHeight(map, (_lng, lat) => {
            const d = (lat - middle.lat) / halfWidthInDegrees;
            return Math.abs(d) < 1 ? (middleAltitude + ridgeAboveTheMiddle) * (1 - d * d) : 0;
        }, 0, middleAltitude + ridgeAboveTheMiddle);

        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 150});
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 140});
        frame();

        expect(map.getPitch()).toBeCloseTo(60, 6);
        expect(map.getCameraTargetElevation()).toBeCloseTo(ridgeAboveTheMiddle, 3);
    });

    test('a pitch drag held over a floor that ends looking where no terrain is drawn leaves the camera on the floor', async () => {
        const map = await createMapUnderATerrainFloorAt20000Meters({});
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockImplementation((lngLat: LngLat) => lngLat.lat < -0.001 ? 10000 : 0);
        vi.spyOn(map.terrain, 'getDrawnSurface').mockReturnValue(null);
        map.redraw();

        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 150});
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 100});
        map._renderTaskQueue.run();
        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 100, clientY: 100});
        map._renderTaskQueue.run();
        map.redraw();

        expect(getCameraMath(map._camera.projectedCamera).getCameraAltitude(map._camera.projectedCamera)).toBeCloseTo(10000, 1);
    });

    test('a pitch drag over terrain whose DEM has not loaded keeps the near clipping plane above the flat surface drawn in its place', async () => {
        const {map, frame} = await createMapOverFlatTerrain({zoom: 17, pitch: 30, maxPitch: 85}, -500);
        const drawnWhileItsDemLoads = {...createDrawnSurface(() => 0, 0, 0), sampleAt: () => ({covered: true, demLoaded: false, ownDem: false, elevation: 0})};
        vi.spyOn(map.terrain, 'getDrawnSurface').mockReturnValue(drawnWhileItsDemLoads);

        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 150});
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 100});
        frame();

        expect(map.getPitch()).toBeCloseTo(55, 6);
        expect(lowestNearPlaneAltitude(map)).toBeCloseTo(0, 1);
    });

    test('a transformCameraUpdate that sets the center elevation during a pitch drag into the terrain leaves the camera and its near clipping plane above it', async () => {
        const map = await createMapUnderATerrainFloorAt20000Meters({transformCameraUpdate: () => ({elevation: 0})});

        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 150});
        simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 100});
        map._renderTaskQueue.run();

        expect(map.getCameraTargetElevation()).toBe(0);
        expect(lowestNearPlaneAltitude(map)).toBeCloseTo(20000, 0);
    });

    test('a rotate drag that swings the camera over a hill and past it lowers the camera again, to where it started', async () => {
        const hill: TerrainHeight = (lng, lat) => {
            const d = Math.hypot(lng * metersPerDegree + 600, lat * metersPerDegree + 300) / 250;
            return d < 1 ? 450 * (1 - d * d) : 0;
        };
        const {map, frame} = await createMapOverShapedTerrain({zoom: 15, pitch: 70, maxPitch: 85}, hill, 0, 450);
        const start = cameraPosition(map);

        simulate.dragInMoves(map.getCanvas(), [40, 100], [160, 100], movesPerDrag, frame, 2);
        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 160, clientY: 100});
        renderFrames(frame, 90);

        expect(map.getZoom()).toBeCloseTo(15, 6);
        expect(getCameraMath(map._camera.projectedCamera).getCameraAltitude(map._camera.projectedCamera)).toBeCloseTo(start[2], 1);
    });

    test('an easeTo that would end with the camera inside the terrain ends with the camera and its near clipping plane above it', async () => {
        const {map, frame} = await createMapOverFlatTerrain({zoom: 13, pitch: 60}, 0);
        const cliffSouthEdge = -0.01;
        setTerrainHeight(map, (_lng, lat) => lat < cliffSouthEdge ? 5000 : 0, 0, 5000);

        map.easeTo({pitch: 70, duration: 500});
        renderFrames(frame, 45);

        expect(map.getCameraTargetElevation()).toBe(0);
        expect(lowestNearPlaneAltitude(map)).toBeCloseTo(5000, 0);
    });

    test('a jumpTo whose camera would be inside the terrain raises the camera and its near clipping plane above it, where the camera was', async () => {
        const {map} = await createMapOverFlatTerrain({zoom: 13, pitch: 45, maxPitch: 85}, 0);
        const cliffSouthEdge = -0.01;
        setTerrainHeight(map, (_lng, lat) => lat < cliffSouthEdge ? 3000 : 0, 0, 3000);
        const {context} = map._camera;
        const asked = projectCamera(setPitch(setZoom(map._camera.renderedState, context, 13.5), 60), context);

        map.jumpTo({zoom: 13.5, pitch: 60});

        expect(map.getCameraTargetElevation()).toBe(0);
        expect(map.getZoom()).toBeCloseTo(12.7034, 4);
        expect(map.getPitch()).toBeCloseTo(29.9058, 4);
        expect(lowestNearPlaneAltitude(map)).toBeCloseTo(3000, 1);
        expect(getCameraMath(map._camera.projectedCamera).getCameraLngLat(map._camera.projectedCamera, context.worldCoordinateHelper).lat).toBeCloseTo(getCameraMath(asked).getCameraLngLat(asked, context.worldCoordinateHelper).lat, 9);
    });

    test('a pitch drag past 90 degrees over terrain that rests before its release leaves the camera where it rested', async () => {
        const {map, frame} = await createMapOverFlatTerrain({zoom: 14, pitch: 60, maxPitch: 110}, 500);
        simulate.dragInMoves(map.getCanvas(), [100, 190], [100, 0], movesPerDrag, frame, 2);
        renderFrames(frame, 10);
        const camera = cameraPosition(map);

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 100, clientY: 0});
        renderFrames(frame, 30);

        expect(cameraMove(camera, cameraPosition(map))).toBeLessThan(0.01);
    });

    test('a pitch drag into terrain on a globe raises the camera onto the terrain and no higher', async () => {
        const map = createMap({interactive: true, zoom: 8, pitch: 45, center: [10, 45]});
        await map.once('load');
        map.setProjection({type: 'globe'});
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']});
        map.setTerrain({source: 'dem'});
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockImplementation((lngLat: LngLat) => lngLat.lat < 44.999 ? 40000 : 0);
        vi.spyOn(map.terrain, 'getDrawnSurface').mockReturnValue(createDrawnSurface(() => 40000, 40000, 40000));
        map.redraw();

        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 190});
        for (let i = 1; i <= 20; i++) {
            simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 190 - 9 * i});
            map._renderTaskQueue.run();
        }

        expect(getCameraMath(map._camera.projectedCamera).getCameraAltitude(map._camera.projectedCamera)).toBeCloseTo(40000, 1);
    });

    test('a pitch drag into terrain in the vertical perspective, at a zoom a globe draws as mercator, raises the camera onto the terrain and no higher', async () => {
        const map = createMap({interactive: true, zoom: 14, pitch: 45, maxPitch: 85, center: [10, 45]});
        await map.once('load');
        map.setProjection({type: 'vertical-perspective'});
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']});
        map.setTerrain({source: 'dem'});
        vi.spyOn(map.terrain, 'getElevationForLngLat').mockImplementation((lngLat: LngLat) => lngLat.lat < 44.9995 ? 400 : 0);
        vi.spyOn(map.terrain, 'getDrawnSurface').mockReturnValue(createDrawnSurface(() => 400, 400, 400));
        map.redraw();

        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 190});
        for (let i = 1; i <= 20; i++) {
            simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 190 - 9 * i});
            map._renderTaskQueue.run();
        }

        expect(getCameraMath(map._camera.projectedCamera).getCameraAltitude(map._camera.projectedCamera)).toBeCloseTo(400, 1);
    });

    test('a pitch drag past 90 degrees on a globe without terrain, with the center not clamped to the ground, keeps the camera above sea level', async () => {
        const map = createMap({interactive: true, zoom: 8, pitch: 80, maxPitch: 120, centerClampedToGround: false, center: [10, 45]});
        await map.once('load');
        map.setProjection({type: 'globe'});
        map.redraw();

        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 190});
        for (let i = 1; i <= 30; i++) {
            simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 190 - 6 * i});
            map._renderTaskQueue.run();
        }

        expect(getCameraMath(map._camera.projectedCamera).getCameraAltitude(map._camera.projectedCamera)).toBeCloseTo(0, 1);
    });

    test('a pitch drag up a slope in the vertical perspective, released while it moves, never moves the camera back down the slope, through the inertia and its end', async () => {
        const slopeRisingSouth: TerrainHeight = (_lng, lat) => Math.max(0, 0.5 * (45 - lat) * metersPerDegree);
        const {map, frame} = await createMapOverShapedTerrain({zoom: 14, pitch: 45, maxPitch: 85, center: [10, 45]}, slopeRisingSouth, 0, 1000);
        map.setProjection({type: 'vertical-perspective'});
        frame();
        simulate.mousedown(map.getCanvas(), {buttons: 2, button: 2, clientX: 100, clientY: 190});
        for (let i = 1; i <= 20; i++) {
            simulate.mousemove(window.document.body, {buttons: 2, clientX: 100, clientY: 190 - 9 * i});
            frame();
        }

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 100, clientY: 10});
        const southwardMoves = southwardCameraMovesOverFrames(map, frame, 60);
        const largestMoveBack = -Math.min(...southwardMoves);

        expect(map.isMoving()).toBe(false);
        expect(largestMoveBack).toBeLessThanOrEqual(0);
    });

    function ridges(list: Array<{y: number; height: number; width: number}>): TerrainHeight {
        return (_lng, lat) => list.reduce((elevation, ridge) => {
            const d = (lat * metersPerDegree - ridge.y) / ridge.width;
            return Math.abs(d) < 1 ? elevation + ridge.height * (1 - d * d) : elevation;
        }, 0);
    }

    async function cameraMovesZoomingOutOver(height: TerrainHeight, max: number): Promise<number[]> {
        const {map, frame} = await createMapOverShapedTerrain({zoom: 16.2, pitch: 60, maxZoom: 18}, height, 0, max);
        const moves = wheelNotches(map, frame, wheelNotch, [111, 124], 4);
        useRealTimers();
        return moves;
    }

    test('a wheel zoom over terrain that rose under the held center moves the center onto that terrain, and its end leaves the camera and the zoom where they were', async () => {
        const {map, frame} = await createMapOverFlatTerrain({zoom: 12, pitch: 70, maxZoom: 18}, 0);

        simulate.wheel(map.getCanvas(), {deltaY: -4 * wheelNotch, clientX: 100, clientY: 100});
        frame();
        setTerrainHeight(map, () => 1000, 1000, 1000);
        wheelNotches(map, frame, -4 * wheelNotch, [100, 100], 12);
        renderFrames(frame, framesOfTheWheelEasing);
        expect(map.isMoving()).toBe(true);
        expect(map.getCameraTargetElevation()).toBe(1000);
        const zoom = map.getZoom();
        const camera = cameraPosition(map);

        renderFrames(frame, framesUntilTheZoomEnds);

        expect(map.isMoving()).toBe(false);
        expect(map.getCameraTargetElevation()).toBe(1000);
        expect(map.getZoom()).toBe(zoom);
        expect(cameraMove(camera, cameraPosition(map))).toBeLessThan(0.01);
    });

    test('a wheel zoom-out over a crest between the camera and the center moves the camera as it would over flat ground at the center\'s elevation', async () => {
        const crest = ridges([{y: -157.7, height: 878.4, width: 318.2}]);
        const overTheCrest = await cameraMovesZoomingOutOver(crest, 880);
        const centerElevation = crest(0, 0);

        const overFlatGround = await cameraMovesZoomingOutOver(() => centerElevation, centerElevation);

        expect(Math.max(...overTheCrest.map((move, i) => Math.abs(move - overFlatGround[i])))).toBeLessThan(1e-5);
    });

    test('a wheel zoom whose screen center slips over a crest never speeds up more than 2.3 times from one frame to the next', async () => {
        const terrain = ridges([{y: -423.8, height: 652.7, width: 363.3}, {y: 8.26, height: 876.5, width: 301.4}, {y: -852.2, height: 382.6, width: 300.4}]);
        const {map, frame} = await createMapOverShapedTerrain({zoom: 14.6, pitch: 70, bearing: 30, maxPitch: 85, maxZoom: 18}, terrain, 0, 2020);

        const moves = wheelNotches(map, frame, -wheelNotch, [23, 79], 13);
        const speedUps = moves.slice(1).map((move, i) => moves[i] > 1 ? move / moves[i] : 0);

        expect(Math.max(...speedUps)).toBeLessThan(2.3);
    });

    test('a wheel zoom around a point over terrain that falls away under the center follows it down, and its end leaves the camera where it was', async () => {
        const fallingSouthward: TerrainHeight = (_lng, lat) => 1000 + 0.2 * lat * metersPerDegree;
        const {map, frame} = await createMapOverShapedTerrain({zoom: 15, pitch: 60, maxZoom: 18}, fallingSouthward, 0, 2000);

        wheelNotches(map, frame, -wheelNotch, [100, 170], 6);
        renderFrames(frame, framesOfTheWheelEasing);
        expect(map.isMoving()).toBe(true);
        expect(map.getCameraTargetElevation()).toBeCloseTo(fallingSouthward(map.getCenter().lng, map.getCenter().lat), 1);
        const camera = cameraPosition(map);

        renderFrames(frame, framesUntilTheZoomEnds);

        expect(map.isMoving()).toBe(false);
        expect(cameraMove(camera, cameraPosition(map))).toBeLessThan(0.001);
    });

    test('a wheel zoom-in toward terrain nearer than maxZoom allows never moves the camera back', async () => {
        const blockSouthEdge = -0.06, blockNorthEdge = -0.04;
        const block: TerrainHeight = (_lng, lat) => lat > blockSouthEdge && lat < blockNorthEdge ? 500 : 0;
        const {map, frame} = await createMapOverShapedTerrain({center: [0.1758, -0.03], zoom: 12, pitch: 80, maxPitch: 85, maxZoom: 12.5}, block, 0, 500);

        simulate.wheel(map.getCanvas(), {deltaY: -wheelNotch, clientX: 100, clientY: 100});
        const southwardMoves = southwardCameraMovesOverFrames(map, frame, framesOfTheWheelEasing + framesUntilTheZoomEnds);

        expect(map.isMoving()).toBe(false);
        expect(Math.max(...southwardMoves)).toBeLessThanOrEqual(0);
    });

    test('a drag at maxZoom toward a slope ends with the camera where the drag left it', async () => {
        const slopeRisingNorth: TerrainHeight = (_lng, lat) => Math.max(0, 0.5 * (lat * metersPerDegree - 20));
        const {map, frame} = await createMapOverShapedTerrain({zoom: 18, pitch: 70, maxPitch: 85, maxZoom: 18}, slopeRisingNorth, 0, 1000);
        simulate.dragInMoves(map.getCanvas(), [100, 50], [100, 150], movesPerDrag, frame);
        renderFrames(frame, 10);
        const cameraAtRelease = cameraPosition(map);

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 0, clientX: 100, clientY: 150});
        renderFrames(frame, 30);
        const cameraMoveAfterRelease = cameraMove(cameraAtRelease, cameraPosition(map));

        expect(cameraMoveAfterRelease).toBeLessThan(0.01);
    });

    test('a flick at maxZoom toward a slope never moves the camera back, through the inertia and its end', async () => {
        const slopeRisingNorth: TerrainHeight = (_lng, lat) => Math.max(0, 0.5 * (lat * metersPerDegree - 20));
        const {map, frame} = await createMapOverShapedTerrain({zoom: 18, pitch: 70, maxPitch: 85, maxZoom: 18}, slopeRisingNorth, 0, 1000);
        simulate.dragInMoves(map.getCanvas(), [100, 50], [100, 150], 6, frame);

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 0, clientX: 100, clientY: 150});
        const southwardMoves = southwardCameraMovesOverFrames(map, frame, 90);
        const largestMoveBack = Math.max(...southwardMoves);

        expect(map.isMoving()).toBe(false);
        expect(largestMoveBack).toBeLessThanOrEqual(0);
    });

    test('a rotate drag below maxZoom, swinging a ridge between the camera and the center, ends with the camera where the drag left it', async () => {
        const ridgeWestOfTheCenter: TerrainHeight = (lng) => Math.abs(lng * metersPerDegree + 36) < 8 ? 30 : 0;
        const {map, frame} = await createMapOverShapedTerrain({zoom: 17.5, pitch: 75, maxPitch: 85, maxZoom: 18}, ridgeWestOfTheCenter, 0, 30);
        simulate.dragInMoves(map.getCanvas(), [100, 100], [212, 100], movesPerDrag, frame, 2);
        renderFrames(frame, 10);
        const cameraAtRelease = cameraPosition(map);

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 2, clientX: 212, clientY: 100});
        renderFrames(frame, 30);
        const cameraMoveAfterRelease = cameraMove(cameraAtRelease, cameraPosition(map));

        expect(cameraMoveAfterRelease).toBeLessThan(0.01);
    });

    test('a drag at maxZoom toward a slope, starting before the terrain is drawn, ends with the camera where the drag left it', async () => {
        const slopeRisingNorth: TerrainHeight = (_lng, lat) => Math.max(0, 0.5 * (lat * metersPerDegree - 20));
        const {map, frame} = await createMapOverShapedTerrain({zoom: 18, pitch: 70, maxPitch: 85, maxZoom: 18}, slopeRisingNorth, 0, 1000);
        const drawn = map.terrain.getDrawnSurface();
        const drawnSurface = vi.spyOn(map.terrain, 'getDrawnSurface').mockReturnValue(null);
        simulate.dragInMoves(map.getCanvas(), [100, 50], [100, 55], 1, frame);
        drawnSurface.mockReturnValue(drawn);
        simulate.dragInMoves(map.getCanvas(), [100, 55], [100, 150], movesPerDrag, frame);
        renderFrames(frame, 10);
        const cameraAtRelease = cameraPosition(map);

        simulate.mouseup(map.getCanvas(), {buttons: 0, button: 0, clientX: 100, clientY: 150});
        renderFrames(frame, 30);
        const cameraMoveAfterRelease = cameraMove(cameraAtRelease, cameraPosition(map));

        expect(cameraMoveAfterRelease).toBeLessThan(0.01);
    });

    test('a wheel zoom over a rise in the terrain under the center that is not drawn yet leaves the held center elevation alone', async () => {
        const slopeRisingNorth = (rise: number): TerrainHeight => (_lng, lat) => 1000 + rise + 50000 * lat;
        const {map, frame} = await createMapOverShapedTerrain({zoom: 14, pitch: 60, maxZoom: 18}, slopeRisingNorth(0), 0, 2000);
        vi.spyOn(map.terrain, 'getDrawnSurface').mockReturnValue(null);
        simulate.wheel(map.getCanvas(), {deltaY: -wheelNotch, clientX: 100, clientY: 100});
        frame();

        setTerrainHeight(map, slopeRisingNorth(500), 0, 2000);
        vi.spyOn(map.terrain, 'getDrawnSurface').mockReturnValue(null);
        renderFrames(frame, 8);

        expect(map.getCameraTargetElevation()).toBe(1000);
    });

    test('a wheel zoom with the center not clamped to the ground leaves the center elevation where it was', async () => {
        const {map, frame} = await createMapOverFlatTerrain({zoom: 12, pitch: 70, maxZoom: 18, centerClampedToGround: false}, 1000);

        wheelNotches(map, frame, -4 * wheelNotch, [100, 100], 4);

        expect(map.getCameraTargetElevation()).toBe(0);
    });

    test('a jumpTo on a globe, from a zoom it draws as a globe to one it draws as mercator, keeps its pitch and zoom with the camera above the terrain', async () => {
        const {map} = await createMapOverFlatTerrain({zoom: 11, pitch: 0, maxPitch: 85}, 600);
        map.setProjection({type: 'globe'});
        map.redraw();

        map.jumpTo({zoom: 14.6, pitch: 80});

        expect(map.getPitch()).toBe(80);
        expect(map.getZoom()).toBeCloseTo(14.6, 6);
    });

});

describe('Keep camera outside terrain', () => {
    test('Try to move camera into terrain', () => {
        let terrainElevation = 10;
        const terrainStub = {} as Terrain;
        terrainStub.getElevationForLngLat = vi.fn(() => terrainElevation);
        terrainStub.getElevationAndDEMStateForLngLat = () => ({elevation: terrainElevation, demState: 'loaded'});
        terrainStub.getDrawnSurface = () => null;
        terrainStub.getMinTileElevationForLngLatZoom = () => 0;
        terrainStub.getMinMaxElevation = () => ({minElevation: null, maxElevation: null});
        terrainStub.update = () => [];
        map.terrain = terrainStub;
        map._camera.terrain = terrainStub;

        // Terrain elevation is 10 everywhere, we are above it at zoom level 15
        // with pitch 45 deg.
        map.jumpTo({center: [0.0, 0.0], bearing: 0, pitch: 45, zoom: 15});
        const initialLngLat = getCameraMath(map._camera.projectedCamera).screenPointToLocation(map._camera.projectedCamera, map._camera.context.worldCoordinateHelper, getCameraPoint(map._camera.projectedCamera));
        const initialAltitude = getCameraMath(map._camera.projectedCamera).getCameraAltitude(map._camera.projectedCamera);
        expect(initialAltitude).toBeCloseTo(516, 0);

        // Now we set the elevation to 5000 everywhere and try to jump to the
        // same position. This would lead to a jump into the terrain, which
        // must not be possible.
        // Camera should be above the terrain, but at the same location as
        // before and with decreased pitch.
        terrainElevation = 5000;
        map.jumpTo({center: [0.0, 0.0], pitch: 45, zoom: 15});

        const lngLat = getCameraMath(map._camera.projectedCamera).screenPointToLocation(map._camera.projectedCamera, map._camera.context.worldCoordinateHelper, getCameraPoint(map._camera.projectedCamera));
        expect(lngLat.lng).toBeCloseTo(initialLngLat.lng);
        expect(lngLat.lat).toBeCloseTo(initialLngLat.lat);
        expect(getCameraMath(map._camera.projectedCamera).getCameraAltitude(map._camera.projectedCamera)).toBeGreaterThan(initialAltitude);
        expect(getCameraMath(map._camera.projectedCamera).getCameraAltitude(map._camera.projectedCamera)).toBeGreaterThan(terrainElevation);
    });
});

describe('queryTerrainElevation', () => {
    afterEach(() => {
        map.remove();
    });

    test('should return null if terrain is not set', () => {
        map.terrain = null;
        const result = map.queryTerrainElevation([0, 0]);
        expect(result).toBeNull();
    });

    test('calls getElevationForLngLat with the location and the transform', () => {
        const getElevationForLngLat = vi.fn();
        map.terrain = {...createTerrain(), getElevationForLngLat} as any as Terrain;
        map._camera.applyStateChange(() => createCameraViewState({minZoom: 0, maxZoom: 22, minPitch: 0, maxPitch: 60, renderWorldCopies: true}));

        map.queryTerrainElevation([1, 2]);

        expect(getElevationForLngLat).toHaveBeenCalledWith(
            expect.objectContaining({lng: 1, lat: 2,}),
            map._camera.projectedCamera.tileZoom
        );
    });
});
