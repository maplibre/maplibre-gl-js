import {describe, test, expect, vi} from 'vitest';
import {mat4} from 'gl-matrix';
import {TerrainGPUResources, getTerrainSkirtLength} from './terrain_gpu_resources.ts';
import {Context} from './context.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {Tile} from '../tile/tile.ts';
import {RGBAImage} from '../util/image.ts';
import {mercatorWorldCoordinateHelper} from '../geo/mercator_coordinate.ts';
import {CRSWorldCoordinateHelper, identityCrs} from '../geo/projection/crs.ts';
import {createNullGL} from '../util/test/null_gl.ts';
import {createMapStore} from '../store/map_state.ts';

import type {Painter} from '../render/painter.ts';
import type {ElevationProvider} from '../tile/elevation_provider.ts';
import type {DEMData} from '../data/dem_data.ts';

function createPainter(): Painter {
    return {
        context: new Context(createNullGL()),
        width: 100,
        height: 100,
        getTileTexture: () => null
    } as any as Painter;
}

function createElevationProvider(getDEMTileOrParent: (tileID: OverscaledTileID) => Tile | undefined = () => undefined): ElevationProvider {
    return {exaggeration: 2, getDEMTileOrParent} as any as ElevationProvider;
}

describe('TerrainGPUResources', () => {
    test('create mesh with border', () => {
        let actualIndexArray;
        let actualVertexArray;
        const painter = {
            context: {
                createIndexBuffer: array => { actualIndexArray = Array.from(array.uint16); },
                createVertexBuffer: array => { actualVertexArray = Array.from(array.int16); }
            },
            width: 1,
            height: 1,
        } as any as Painter;
        const gpuResources = new TerrainGPUResources(painter, createElevationProvider(), createMapStore());
        gpuResources.meshSize = 4;
        gpuResources.getMesh(new OverscaledTileID(2, 0, 2, 1, 1), false);
        expect(actualIndexArray).toStrictEqual([0, 5, 6, 0, 6, 1, 1, 6, 7, 1, 7, 2, 2, 7, 8, 2, 8, 3, 3, 8, 9, 3, 9, 4, 5, 10, 11, 5, 11, 6, 6, 11, 12, 6, 12, 7, 7, 12, 13, 7, 13, 8, 8, 13, 14, 8, 14, 9, 10, 15, 16, 10, 16, 11, 11, 16, 17, 11, 17, 12, 12, 17, 18, 12, 18, 13, 13, 18, 19, 13, 19, 14, 15, 20, 21, 15, 21, 16, 16, 21, 22, 16, 22, 17, 17, 22, 23, 17, 23, 18, 18, 23, 24, 18, 24, 19, 20, 30, 31, 20, 31, 21, 0, 26, 25, 0, 1, 26, 21, 31, 32, 21, 32, 22, 1, 27, 26, 1, 2, 27, 22, 32, 33, 22, 33, 23, 2, 28, 27, 2, 3, 28, 23, 33, 34, 23, 34, 24, 3, 29, 28, 3, 4, 29, 35, 36, 38, 35, 38, 37, 45, 48, 46, 45, 47, 48, 37, 38, 40, 37, 40, 39, 47, 50, 48, 47, 49, 50, 39, 40, 42, 39, 42, 41, 49, 52, 50, 49, 51, 52, 41, 42, 44, 41, 44, 43, 51, 54, 52, 51, 53, 54, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        expect(actualVertexArray).toStrictEqual([0, 0, 0, 2048, 0, 0, 4096, 0, 0, 6144, 0, 0, 8192, 0, 0, 0, 2048, 0, 2048, 2048, 0, 4096, 2048, 0, 6144, 2048, 0, 8192, 2048, 0, 0, 4096, 0, 2048, 4096, 0, 4096, 4096, 0, 6144, 4096, 0, 8192, 4096, 0, 0, 6144, 0, 2048, 6144, 0, 4096, 6144, 0, 6144, 6144, 0, 8192, 6144, 0, 0, 8192, 0, 2048, 8192, 0, 4096, 8192, 0, 6144, 8192, 0, 8192, 8192, 0, 0, 0, 1, 2048, 0, 1, 4096, 0, 1, 6144, 0, 1, 8192, 0, 1, 0, 8192, 1, 2048, 8192, 1, 4096, 8192, 1, 6144, 8192, 1, 8192, 8192, 1, 0, 0, 0, 0, 0, 1, 0, 2048, 0, 0, 2048, 1, 0, 4096, 0, 0, 4096, 1, 0, 6144, 0, 0, 6144, 1, 0, 8192, 0, 0, 8192, 1, 8192, 0, 0, 8192, 0, 1, 8192, 2048, 0, 8192, 2048, 1, 8192, 4096, 0, 8192, 4096, 1, 8192, 6144, 0, 8192, 6144, 1, 8192, 8192, 0, 8192, 8192, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    });

    test('create mesh without a border when the skirt length is none', () => {
        let vertexCount: number;
        const painter = {
            context: {
                createIndexBuffer: () => {},
                createVertexBuffer: array => { vertexCount = array.length; }
            }
        } as any as Painter;
        const gpuResources = new TerrainGPUResources(painter, createElevationProvider(), createMapStore(), 'none');
        gpuResources.meshSize = 4;

        gpuResources.getMesh(new OverscaledTileID(2, 0, 2, 1, 1), false);

        expect(vertexCount).toBe(25);
    });

    test('getTerrainData gives a flat 1x1 DEM for a tile whose DEM data has not loaded', () => {
        const gpuResources = new TerrainGPUResources(createPainter(), createElevationProvider(), createMapStore());

        const terrainData = gpuResources.getTerrainData(new OverscaledTileID(5, 0, 5, 17, 11));

        expect(terrainData.u_terrain_dim).toBe(1);
        expect(terrainData.u_terrain_unpack).toEqual([0, 0, 0, 0]);
        expect(terrainData.u_terrain_exaggeration).toBe(2);
        expect(terrainData.texture).toBeTruthy();
        expect(terrainData.depthTexture).toBeTruthy();
    });

    test('getTerrainData uploads the DEM of the tile the terrain reads, once, and maps the tile into it', () => {
        const demTile = new Tile(new OverscaledTileID(4, 0, 4, 8, 5), 256);
        const getPixels = vi.fn(() => new RGBAImage({width: 1, height: 1}, new Uint8Array(4)));
        demTile.dem = {dim: 256, stride: 258, getPixels, getUnpackVector: () => [6553.6, 25.6, 0.1, 10000.0]} as any as DEMData;
        const gpuResources = new TerrainGPUResources(createPainter(), createElevationProvider(() => demTile), createMapStore());
        const tileID = new OverscaledTileID(5, 0, 5, 17, 11);

        const terrainData = gpuResources.getTerrainData(tileID);
        gpuResources.getTerrainData(tileID);

        expect(getPixels).toHaveBeenCalledTimes(1);
        expect(terrainData.tile).toBe(demTile);
        expect(terrainData.texture).toBe(demTile.demTexture.texture);
        expect(terrainData.u_terrain_dim).toBe(256);
        const halfOfDEMTile = 1 / (8192 * 2);
        expect(terrainData.u_terrain_matrix[0]).toBeCloseTo(halfOfDEMTile);
        expect(terrainData.u_terrain_matrix[12]).toBeCloseTo(0.5);
        expect(terrainData.u_terrain_matrix[13]).toBeCloseTo(0.5);
    });

    test('updateDepthView is true once for a camera and its terrain tiles, and again when either changes', () => {
        const gpuResources = new TerrainGPUResources(createPainter(), createElevationProvider(), createMapStore());
        const matrix = mat4.identity(new Float64Array(16));
        const tileIDs = [new OverscaledTileID(1, 0, 1, 0, 0), new OverscaledTileID(1, 0, 1, 1, 0)];

        expect(gpuResources.updateDepthView(matrix, tileIDs)).toBe(true);
        expect(gpuResources.updateDepthView(matrix, tileIDs)).toBe(false);

        expect(gpuResources.updateDepthView(mat4.fromScaling(new Float64Array(16), [2, 2, 2]), tileIDs)).toBe(true);
        expect(gpuResources.updateDepthView(mat4.fromScaling(new Float64Array(16), [2, 2, 2]), tileIDs)).toBe(false);

        expect(gpuResources.updateDepthView(mat4.fromScaling(new Float64Array(16), [2, 2, 2]), [tileIDs[0]])).toBe(true);
    });

    test('updateDepthView is true once after any number of markDepthDirty', () => {
        const gpuResources = new TerrainGPUResources(createPainter(), createElevationProvider(), createMapStore());
        const matrix = mat4.identity(new Float64Array(16));
        gpuResources.updateDepthView(matrix, []);

        gpuResources.markDepthDirty();
        gpuResources.markDepthDirty();

        expect(gpuResources.updateDepthView(matrix, [])).toBe(true);
        expect(gpuResources.updateDepthView(matrix, [])).toBe(false);
    });

    test('marks the depth dirty when a DEM tile of the terrain loads, until it is destroyed', () => {
        const store = createMapStore();
        const gpuResources = new TerrainGPUResources(createPainter(), createElevationProvider(), store);
        const matrix = mat4.identity(new Float64Array(16));
        gpuResources.updateDepthView(matrix, []);

        store.setState((state) => ({terrain: {...state.terrain, demRevision: state.terrain.demRevision + 1}}));
        expect(gpuResources.updateDepthView(matrix, [])).toBe(true);

        gpuResources.destroy();
        store.setState((state) => ({terrain: {...state.terrain, demRevision: state.terrain.demRevision + 1}}));
        expect(gpuResources.updateDepthView(matrix, [])).toBe(false);
    });

    test('destroy does not throw', () => {
        const gpuResources = new TerrainGPUResources(createPainter(), createElevationProvider(), createMapStore());

        gpuResources.getDepthFramebuffer();
        gpuResources.getMesh(new OverscaledTileID(0, 0, 0, 0, 0), false);

        expect(() => gpuResources.destroy()).not.toThrow();
    });
});

describe('getTerrainSkirtLength', () => {
    test('is a fifth of the tile width in meters at the equator in mercator', () => {
        expect(getTerrainSkirtLength(16, mercatorWorldCoordinateHelper)).toBe(122.16256373312942);
    });

    test('is a fifth of the tile width in CRS meters, 36 at zoom 0 of the 180 meter identity world and 18 at zoom 1', () => {
        const identityCrsWorld = new CRSWorldCoordinateHelper(identityCrs);

        expect(getTerrainSkirtLength(0, identityCrsWorld)).toBe(36);
        expect(getTerrainSkirtLength(1, identityCrsWorld)).toBe(18);
    });
});
