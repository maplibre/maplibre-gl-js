import {coveringTiles} from '../geo/projection/covering_tiles.ts';
import {getCameraMath} from '../camera/camera_math_factory.ts';
import {OverscaledTileID} from './tile_id.ts';

import type {Source} from '../source/source.ts';
import type {Terrain} from '../render/terrain.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

export type TileView = {
    projectedCamera: ProjectedCamera;
    worldCoordinateHelper: WorldCoordinateHelper;
    terrain?: Terrain;
    /** The highest elevation above the terrain at which the source's layers draw. */
    maxContentElevation: number;
};

/**
 * @internal
 * Picks the tiles of a source that a consumer of the source needs for a view.
 */
export interface TileStrategy {
    /**
     * Whether the source's layers draw the tiles the strategy picks. Tiles that are not drawn are loaded and kept
     * for their consumer, and are picked whether or not a layer uses the source.
     */
    readonly drawn: boolean;
    getTileIDs(view: TileView): OverscaledTileID[];
}

/**
 * @internal
 * Picks the tiles the layers of a source draw.
 */
export class LayerTileStrategy implements TileStrategy {
    readonly drawn = true;
    _source: Source;
    _zoomLevelsToOverscale: number | undefined;

    /**
     * @param zoomLevelsToOverscale - see {@link MapOptions.zoomLevelsToOverscale}
     */
    constructor(source: Source, zoomLevelsToOverscale?: number) {
        this._source = source;
        this._zoomLevelsToOverscale = zoomLevelsToOverscale;
    }

    getTileIDs({projectedCamera, worldCoordinateHelper, terrain, maxContentElevation}: TileView): OverscaledTileID[] {
        const source = this._source;
        if (source.tileID) { // image source
            return getCameraMath(projectedCamera).getVisibleUnwrappedCoordinates(projectedCamera, worldCoordinateHelper, source.tileID)
                .map((unwrapped) => new OverscaledTileID(unwrapped.canonical.z, unwrapped.wrap, unwrapped.canonical.z, unwrapped.canonical.x, unwrapped.canonical.y));
        }

        const tileIDs = coveringTiles(projectedCamera, worldCoordinateHelper, {
            tileSize: source.tileSize,
            minzoom: source.minzoom,
            maxzoom: source.type === 'vector' && this._zoomLevelsToOverscale !== undefined
                ? Math.max(source.maxzoom, projectedCamera.maxZoom - this._zoomLevelsToOverscale)
                : source.maxzoom,
            roundZoom: source.roundZoom,
            reparseOverscaled: source.reparseOverscaled,
            terrain,
            calculateTileZoom: source.calculateTileZoom,
            maxContentElevation,
        });

        return inBounds(source, tileIDs);
    }
}

/**
 * @internal
 * Picks the tiles of a raster-dem source that the terrain reads its elevation from.
 */
export class TerrainTileStrategy implements TileStrategy {
    readonly drawn = false;
    _source: Source;

    constructor(source: Source) {
        this._source = source;
    }

    getTileIDs({projectedCamera, worldCoordinateHelper, terrain}: TileView): OverscaledTileID[] {
        const source = this._source;
        const tileIDs = inBounds(source, coveringTiles(projectedCamera, worldCoordinateHelper, {
            tileSize: getTerrainTileSize(source),
            minzoom: source.minzoom,
            maxzoom: source.maxzoom,
            roundZoom: false,
            reparseOverscaled: source.reparseOverscaled,
            terrain,
            calculateTileZoom: source.calculateTileZoom,
        }));

        // also load parent tiles for complete rendering of 3d terrain levels
        const ancestors = [];
        for (const tileID of tileIDs) {
            if (tileID.canonical.z <= source.minzoom) continue;
            ancestors.push(tileID.scaledTo(tileID.canonical.z - 1));
            // load very low zoom to calculate tile visibility in coveringTiles and high zoom levels correct
            ancestors.push(tileID.scaledTo(Math.max(source.minzoom, Math.min(tileID.canonical.z, 5))));
        }

        return tileIDs.concat(ancestors);
    }
}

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
 * @param terrainTileSize - the size of the terrain's tiles, see {@link getTerrainTileSize}
 * @param terrain - the terrain, whose elevation decides which tiles the camera sees
 */
export function getTerrainTileIDs(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrainTileSize: number, terrain: Terrain): OverscaledTileID[] {
    return coveringTiles(projectedCamera, worldCoordinateHelper, {
        tileSize: terrainTileSize,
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

function inBounds(source: Source, tileIDs: OverscaledTileID[]): OverscaledTileID[] {
    return source.hasTile ? tileIDs.filter((tileID) => source.hasTile(tileID)) : tileIDs;
}
