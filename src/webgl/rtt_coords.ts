import {mat4} from 'gl-matrix';
import {EXTENT} from '../data/extent.ts';
import {createMat4f64} from '../util/util.ts';

import type {Tile} from '../tile/tile.ts';
import type {CanonicalTileRange} from '../source/image_source.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';

/**
 * Searches for the corresponding current renderable terrain-tiles
 * @param terrainTiles - the terrain's renderable tiles
 * @param tileID - the tile to look for
 * @returns the tiles that were found
 */
export function getTerrainCoords(
    terrainTiles: Tile[],
    tileID: OverscaledTileID,
    terrainTileRanges?: Record<string, CanonicalTileRange>
): Record<string, OverscaledTileID> {
    if (terrainTileRanges) {
        return getTerrainCoordsForTileRanges(terrainTiles, tileID, terrainTileRanges);
    } else {
        return getTerrainCoordsForRegularTile(terrainTiles, tileID);
    }
}

/**
 * Searches for the corresponding current renderable terrain-tiles.
 * Includes terrain tiles that are either:
 * - the same as the tileID
 * - a parent of the tileID
 * - a child of the tileID
 * @param terrainTiles - the terrain's renderable tiles
 * @param tileID - the tile to look for
 * @returns the tiles that were found
 */
function getTerrainCoordsForRegularTile(terrainTiles: Tile[], tileID: OverscaledTileID): Record<string, OverscaledTileID> {
    const coords: Record<string, OverscaledTileID> = {};
    for (const {tileID: terrainTileID} of terrainTiles) {
        const isSameTile = terrainTileID.canonical.equals(tileID.canonical);
        const isTerrainTileChild = terrainTileID.canonical.isChildOf(tileID.canonical);
        if (!isSameTile && !isTerrainTileChild && !tileID.canonical.isChildOf(terrainTileID.canonical)) continue;

        const coord = tileID.clone();
        const mat = createMat4f64();
        if (isSameTile) {
            mat4.ortho(mat, 0, EXTENT, EXTENT, 0, 0, 1);
        } else if (isTerrainTileChild) {
            const dz = terrainTileID.canonical.z - tileID.canonical.z;
            const dx = terrainTileID.canonical.x - (terrainTileID.canonical.x >> dz << dz);
            const dy = terrainTileID.canonical.y - (terrainTileID.canonical.y >> dz << dz);
            const size = EXTENT >> dz;
            mat4.ortho(mat, 0, size, size, 0, 0, 1); // Note: we are using `size` instead of `EXTENT` here
            mat4.translate(mat, mat, [-dx * size, -dy * size, 0]);
        } else {
            const dz = tileID.canonical.z - terrainTileID.canonical.z;
            const dx = tileID.canonical.x - (tileID.canonical.x >> dz << dz);
            const dy = tileID.canonical.y - (tileID.canonical.y >> dz << dz);
            const size = EXTENT >> dz;
            mat4.ortho(mat, 0, EXTENT, EXTENT, 0, 0, 1);
            mat4.translate(mat, mat, [dx * size, dy * size, 0]);
            mat4.scale(mat, mat, [1 / (2 ** dz), 1 / (2 ** dz), 0]);
        }
        coord.terrainRttPosMatrix32f = new Float32Array(mat);
        coords[terrainTileID.key] = coord;
    }
    return coords;
}

/**
 * Searches for the corresponding current renderable terrain-tiles.
 * Includes terrain tiles that are within terrain tile ranges.
 * @param terrainTiles - the terrain's renderable tiles
 * @param tileID - the tile to look for
 * @returns the tiles that were found
 */
function getTerrainCoordsForTileRanges(
    terrainTiles: Tile[],
    tileID: OverscaledTileID,
    terrainTileRanges: Record<string, CanonicalTileRange>
): Record<string, OverscaledTileID> {
    const coords: Record<string, OverscaledTileID> = {};
    for (const {tileID: terrainTileID} of terrainTiles) {
        if (!isWithinTileRanges(terrainTileID, terrainTileRanges)) {
            continue;
        }

        const coord = tileID.clone();
        const mat = createMat4f64();
        if (terrainTileID.canonical.z === tileID.canonical.z) {
            const dx = tileID.canonical.x - terrainTileID.canonical.x
                + tileID.wrap * (1 << tileID.canonical.z); // include wrap shift
            const dy = tileID.canonical.y - terrainTileID.canonical.y;
            mat4.ortho(mat, 0, EXTENT, EXTENT, 0, 0, 1);
            mat4.translate(mat, mat, [dx * EXTENT, dy * EXTENT, 0]);
        } else if (terrainTileID.canonical.z > tileID.canonical.z) {
            const dz = terrainTileID.canonical.z - tileID.canonical.z;
            // this translation is needed to project tileID to terrainTileID zoom level
            const dx = terrainTileID.canonical.x - (terrainTileID.canonical.x >> dz << dz)
                + tileID.wrap * (1 << terrainTileID.canonical.z); // include wrap shift
            const dy = terrainTileID.canonical.y - (terrainTileID.canonical.y >> dz << dz);
            // this translation is needed if terrainTileID is not a parent of tileID
            const dx2 = tileID.canonical.x - (terrainTileID.canonical.x >> dz);
            const dy2 = tileID.canonical.y - (terrainTileID.canonical.y >> dz);

            const size = EXTENT >> dz;
            mat4.ortho(mat, 0, size, size, 0, 0, 1);
            mat4.translate(mat, mat, [-dx * size + dx2 * EXTENT, -dy * size + dy2 * EXTENT, 0]);
        } else { // terrainTileID.canonical.z < tileID.canonical.z
            const dz = tileID.canonical.z - terrainTileID.canonical.z;
            // this translation is needed to project tileID to terrainTileID zoom level
            const dx = tileID.canonical.x - (tileID.canonical.x >> dz << dz)
                + tileID.wrap * (1 << tileID.canonical.z); // include wrap shift
            const dy = tileID.canonical.y - (tileID.canonical.y >> dz << dz);
            // this translation is needed if terrainTileID is not a parent of tileID
            const dx2 = (tileID.canonical.x >> dz) - terrainTileID.canonical.x;
            const dy2 = (tileID.canonical.y >> dz) - terrainTileID.canonical.y;

            const size = EXTENT << dz;
            mat4.ortho(mat, 0, size, size, 0, 0, 1);
            mat4.translate(mat, mat, [dx * EXTENT + dx2 * size, dy * EXTENT + dy2 * size, 0]);
        }
        coord.terrainRttPosMatrix32f = new Float32Array(mat);
        coords[terrainTileID.key] = coord;
    }
    return coords;
}

/**
 * Checks whether a tile is within the canonical tile ranges.
 * @param tileID - Tile to check
 * @param canonicalTileRanges - Canonical tile ranges
 * @returns
 */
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
