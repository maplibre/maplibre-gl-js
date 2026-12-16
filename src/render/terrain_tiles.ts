import {coveringTiles, type TileTerrain} from '../geo/projection/covering_tiles.ts';

import type {OverscaledTileID} from '../tile/tile_id.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

/** The lowest zoom of the terrain's tiles. */
export const TERRAIN_MIN_ZOOM = 0;
/** The highest zoom of the terrain's tiles. */
export const TERRAIN_MAX_ZOOM = 22;

/**
 * The terrain's tiles in view, nearest to the camera first. They form the grid the terrain is drawn on, whether or
 * not the raster-dem source has tiles there.
 * @param terrain - the terrain, whose tile size the grid has and whose elevation decides which tiles the camera sees
 */
export function getTerrainTileIDs(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: TileTerrain & {readonly tileSize: number}): OverscaledTileID[] {
    return coveringTiles(projectedCamera, worldCoordinateHelper, {
        tileSize: terrain.tileSize,
        minzoom: TERRAIN_MIN_ZOOM,
        maxzoom: TERRAIN_MAX_ZOOM,
        reparseOverscaled: false,
        terrain
    });
}
