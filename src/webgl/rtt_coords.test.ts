import {describe, test, expect} from 'vitest';
import {getTerrainCoords} from './rtt_coords.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {Tile} from '../tile/tile.ts';

describe('getTerrainCoords', () => {
    test('includes only overlapping tiles', () => {
        const testTile = new OverscaledTileID(2, 0, 2, 1, 1);
        const terrainChildTile = new OverscaledTileID(3, 0, 3, 3, 2);
        const terrainParentTile = new OverscaledTileID(1, 0, 1, 0, 0);
        const terrainSameTile = new OverscaledTileID(2, 0, 2, 1, 1);
        const terrainNonOverlappingTile = new OverscaledTileID(3, 0, 3, 0, 0);
        const terrainTiles = [
            new Tile(terrainChildTile, 256),
            new Tile(terrainParentTile, 256),
            new Tile(terrainSameTile, 256),
            new Tile(terrainNonOverlappingTile, 256),
        ];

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

        const resultOverlapping = getTerrainCoords([new Tile(terrainTileRenderable, 256)], testTileOverlapping, terrainTileRanges);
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

        const resultOverlapping = getTerrainCoords([new Tile(terrainTileRenderable, 256)], testTileOverlapping, terrainTileRanges);
        expect(resultOverlapping[terrainTileRenderable.key]).toBeFalsy();
    });
});
