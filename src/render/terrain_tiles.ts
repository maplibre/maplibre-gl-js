import {coveringTiles} from '../geo/projection/covering_tiles.ts';

import type {Source} from '../source/source.ts';
import type {Terrain} from './terrain.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

/**
 * raster-dem tiles will load for performance the actualZoom - deltaZoom zoom-level.
 */
const TERRAIN_DELTA_ZOOM = 1;

/** The lowest zoom of the terrain's tiles. */
export const TERRAIN_MIN_ZOOM = 0;
/** The highest zoom of the terrain's tiles. */
export const TERRAIN_MAX_ZOOM = 22;

/**
 * The size of the terrain's tiles, which the raster-dem tiles the terrain reads are picked for.
 * @param source - the terrain's raster-dem source
 */
export function getTerrainTileSize(source: Source): number {
    return source.tileSize * 2 ** TERRAIN_DELTA_ZOOM;
}

/**
 * The terrain's tiles in view, nearest to the camera first. They form the grid the terrain is drawn on, whether or
 * not the raster-dem source has tiles there.
 * @param terrain - the terrain, whose tile size the grid has and whose elevation decides which tiles the camera sees
 */
export function getTerrainTileIDs(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: Terrain): OverscaledTileID[] {
    return coveringTiles(projectedCamera, worldCoordinateHelper, {
        tileSize: terrain.tileSize,
        minzoom: TERRAIN_MIN_ZOOM,
        maxzoom: TERRAIN_MAX_ZOOM,
        reparseOverscaled: false,
        terrain
    });
}

/**
 * The zoom of the raster-dem tile that covers a terrain tile: `TERRAIN_DELTA_ZOOM` below the terrain tile, kept within
 * the source's zoom range, so a terrain tile at the source's minzoom uses the source tile at that zoom.
 * @param source - the terrain's raster-dem source
 * @param tileID - the terrain tile
 * @returns the zoom, or undefined where the source has no tiles at or below the terrain tile's zoom
 */
export function getTerrainSourceZoom(source: Source, tileID: OverscaledTileID): number | undefined {
    let z = Math.min(tileID.overscaledZ - TERRAIN_DELTA_ZOOM, source.maxzoom);
    if (z < source.minzoom) z = source.minzoom;
    return z <= tileID.overscaledZ ? z : undefined;
}
