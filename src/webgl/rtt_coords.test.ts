import {describe, test, expect} from 'vitest';
import {getTerrainCoords} from './rtt_coords.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';

/** Where a point of a source's tile lands in a terrain tile's texture, which spans -1 to 1. */
function toTexture({terrainRttPosMatrix32f: m}: OverscaledTileID, x: number, y: number): [number, number] {
    return [m[0] * x + m[12], m[5] * y + m[13]];
}

/** Tile ranges that take in every terrain tile at zoom 1 and 2. */
const wholeWorldRange = {minTileX: 0, maxTileX: 3, minTileY: 0, maxTileY: 3, minTileXWrapped: 0, maxTileXWrapped: 3, minWrap: 0, maxWrap: 0};

describe('getTerrainCoords', () => {
    test('draws a parent tile into the texture of the terrain tile that is its bottom right quarter', () => {
        const terrainTile = new OverscaledTileID(2, 0, 2, 1, 1);
        const coord = getTerrainCoords([terrainTile], new OverscaledTileID(1, 0, 1, 0, 0))[terrainTile.key];

        expect(toTexture(coord, 4096, 4096)).toEqual([-1, 1]);
        expect(toTexture(coord, 8192, 8192)).toEqual([1, -1]);
    });

    test('draws a child tile into its quarter of the texture of the terrain tile', () => {
        const terrainTile = new OverscaledTileID(1, 0, 1, 0, 0);
        const coord = getTerrainCoords([terrainTile], new OverscaledTileID(2, 0, 2, 1, 1))[terrainTile.key];

        expect(toTexture(coord, 0, 0)).toEqual([0, 0]);
        expect(toTexture(coord, 8192, 8192)).toEqual([1, -1]);
    });

    test('moves an image tile of the next world copy to the right by a world, at the zoom of the terrain tile and below it', () => {
        const imageTile = new OverscaledTileID(1, 1, 1, 0, 0);
        const sameZoom = new OverscaledTileID(1, 0, 1, 0, 0);
        const finer = new OverscaledTileID(2, 0, 2, 0, 0);
        const coords = getTerrainCoords([sameZoom, finer], imageTile, {1: wholeWorldRange, 2: wholeWorldRange});

        expect(toTexture(coords[sameZoom.key], 0, 0)).toEqual([3, 1]);
        expect(toTexture(coords[finer.key], 0, 0)).toEqual([7, 1]);
    });

    test('includes only overlapping tiles', () => {
        const testTile = new OverscaledTileID(2, 0, 2, 1, 1);
        const terrainChildTile = new OverscaledTileID(3, 0, 3, 3, 2);
        const terrainParentTile = new OverscaledTileID(1, 0, 1, 0, 0);
        const terrainSameTile = new OverscaledTileID(2, 0, 2, 1, 1);
        const terrainNonOverlappingTile = new OverscaledTileID(3, 0, 3, 0, 0);
        const terrainTiles = [terrainChildTile, terrainParentTile, terrainSameTile, terrainNonOverlappingTile];

        const result = getTerrainCoords(terrainTiles, testTile);
        expect(result[terrainChildTile.key]).toBeTruthy();
        expect(result[terrainParentTile.key]).toBeTruthy();
        expect(result[terrainSameTile.key]).toBeTruthy();
        expect(result[terrainNonOverlappingTile.key]).toBeFalsy();
    });

    test('with a custom range includes overlapping terrain tiles', () => {
        const testTileOverlapping = new OverscaledTileID(2, 0, 2, 0, 0);
        const terrainTileRenderable = new OverscaledTileID(3, 0, 3, 3, 2);
        const terrainTileRanges = {
            3: {
                minTileX: 2,
                maxTileX: 4,
                minTileY: 1,
                maxTileY: 3,
                minTileXWrapped: 2,
                maxTileXWrapped: 4,
                minWrap: 0,
                maxWrap: 0
            }
        };

        const resultOverlapping = getTerrainCoords([terrainTileRenderable], testTileOverlapping, terrainTileRanges);
        expect(resultOverlapping[terrainTileRenderable.key]).toBeTruthy();
    });

    test('with a custom range ignores non-overlapping terrain tiles', () => {
        const testTileOverlapping = new OverscaledTileID(2, 0, 2, 0, 0);
        const terrainTileRenderable = new OverscaledTileID(3, 0, 3, 3, 2);
        const terrainTileRanges = {
            3: {
                minTileX: 4,
                maxTileX: 6,
                minTileY: 1,
                maxTileY: 3,
                minTileXWrapped: 4,
                maxTileXWrapped: 6,
                minWrap: 0,
                maxWrap: 0
            }
        };

        const resultOverlapping = getTerrainCoords([terrainTileRenderable], testTileOverlapping, terrainTileRanges);
        expect(resultOverlapping[terrainTileRenderable.key]).toBeFalsy();
    });
});
