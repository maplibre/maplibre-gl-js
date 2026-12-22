import {mat4} from 'gl-matrix';
import {EXTENT} from '../data/extent.ts';
import {createMat4f64} from '../util/util.ts';

import type {CanonicalTileRange} from '../source/image_source.ts';
import type {CanonicalTileID, OverscaledTileID} from '../tile/tile_id.ts';

/**
 * Finds the terrain tiles in view that a tile of a source is draped over: the tile itself, its parents and its
 * children, or for an image source the terrain tiles within its ranges.
 * @param terrainTileIDs - the terrain tiles in view
 * @param tileID - the source's tile
 * @param terrainTileRanges - by zoom, the terrain tiles an image source's tile overlaps, which reaches beyond a tile's bounds
 * @returns by the key of each terrain tile found, a copy of `tileID` that carries the matrix which draws the source's
 * tile into that terrain tile's texture
 */
export function getTerrainCoords(
    terrainTileIDs: OverscaledTileID[],
    tileID: OverscaledTileID,
    terrainTileRanges?: Record<string, CanonicalTileRange>
): Record<string, OverscaledTileID> {
    const coords: Record<string, OverscaledTileID> = {};
    const wrap = terrainTileRanges ? tileID.wrap : 0;
    for (const terrainTileID of terrainTileIDs) {
        const isDraped = terrainTileRanges ?
            isWithinTileRanges(terrainTileID, terrainTileRanges) :
            isSameOrRelated(terrainTileID.canonical, tileID.canonical);
        if (!isDraped) continue;

        const coord = tileID.clone();
        coord.terrainRttPosMatrix32f = getDrapeMatrix(terrainTileID.canonical, tileID.canonical, wrap);
        coords[terrainTileID.key] = coord;
    }
    return coords;
}

function isSameOrRelated(a: CanonicalTileID, b: CanonicalTileID): boolean {
    return a.equals(b) || a.isChildOf(b) || b.isChildOf(a);
}

/**
 * The matrix that draws a source's tile into the texture of a terrain tile: the tile is scaled by the zooms between
 * the two and moved to where it lies as seen from the terrain tile's top left corner.
 * @param wrap - the world copy the source's tile is in
 */
function getDrapeMatrix(terrainTile: CanonicalTileID, tile: CanonicalTileID, wrap: number): Float32Array {
    const scale = 2 ** (terrainTile.z - tile.z);
    const x = (tile.x + wrap * 2 ** tile.z) * scale - terrainTile.x;
    const y = tile.y * scale - terrainTile.y;

    const matrix = createMat4f64();
    mat4.ortho(matrix, 0, EXTENT, EXTENT, 0, 0, 1);
    mat4.translate(matrix, matrix, [x * EXTENT, y * EXTENT, 0]);
    mat4.scale(matrix, matrix, [scale, scale, 1]);
    return new Float32Array(matrix);
}

/** Whether a terrain tile is within the canonical tile ranges. */
function isWithinTileRanges(
    tileID: OverscaledTileID,
    canonicalTileRanges: Record<string, CanonicalTileRange>
): boolean {
    const range = canonicalTileRanges[tileID.canonical.z];

    return !!range && (
        tileID.wrap > range.minWrap || tileID.wrap < range.maxWrap ||
        tileID.canonical.x >= range.minTileXWrapped &&
        tileID.canonical.x <= range.maxTileXWrapped &&
        tileID.canonical.y >= range.minTileY &&
        tileID.canonical.y <= range.maxTileY
    );
}
