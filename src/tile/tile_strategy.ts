import {coveringTiles, type TileTerrain} from '../geo/projection/covering_tiles.ts';
import {getCameraMath} from '../camera/camera_math_factory.ts';
import {OverscaledTileID} from './tile_id.ts';

import type {Source} from '../source/source.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

/**
 * @internal
 * The view a {@link TileStrategy} picks tiles for.
 */
export type TileView = {
    projectedCamera: ProjectedCamera;
    worldCoordinateHelper: WorldCoordinateHelper;
    terrain?: TileTerrain;
    /** The highest elevation above the terrain at which the source's layers draw. */
    maxContentElevation: number;
};

/**
 * @internal
 * The tiles a {@link TileStrategy} picks. All of them are loaded and kept.
 */
export type PickedTiles = {
    /** The tiles the source's layers draw. */
    draw: OverscaledTileID[];
    /** The tiles the consumer reads, which the source's layers leave out unless `draw` has them as well. */
    keep: OverscaledTileID[];
};

/**
 * @internal
 * Picks the tiles of a source that a consumer of the source needs for a view. A source is needed for as long as its
 * tile manager has a strategy, see {@link TileManager.isNeeded}.
 */
export interface TileStrategy {
    getTileIDs(view: TileView): PickedTiles;
}

/**
 * @internal
 * Picks the tiles the layers of a source draw. The style adds it to the source's tile manager while a layer that is not
 * hidden uses the source.
 */
export class LayerTileStrategy implements TileStrategy {
    _source: Source;
    _zoomLevelsToOverscale: number | undefined;

    /**
     * @param zoomLevelsToOverscale - see {@link MapOptions.zoomLevelsToOverscale}
     */
    constructor(source: Source, zoomLevelsToOverscale?: number) {
        this._source = source;
        this._zoomLevelsToOverscale = zoomLevelsToOverscale;
    }

    getTileIDs({projectedCamera, worldCoordinateHelper, terrain, maxContentElevation}: TileView): PickedTiles {
        const source = this._source;
        if (source.tileID) { // image source
            const draw = getCameraMath(projectedCamera).getVisibleUnwrappedCoordinates(projectedCamera, worldCoordinateHelper, source.tileID)
                .map((unwrapped) => new OverscaledTileID(unwrapped.canonical.z, unwrapped.wrap, unwrapped.canonical.z, unwrapped.canonical.x, unwrapped.canonical.y));
            return {draw, keep: []};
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

        return {draw: inBounds(source, tileIDs), keep: []};
    }
}

/**
 * raster-dem tiles will load for performance the actualZoom - deltaZoom zoom-level.
 */
export const TERRAIN_DELTA_ZOOM = 1;
/** The lowest zoom of the terrain's tiles. */
export const TERRAIN_MIN_ZOOM = 0;
/** The highest zoom of the terrain's tiles. */
export const TERRAIN_MAX_ZOOM = 22;

/**
 * @internal
 * Picks the tiles of a raster-dem source that the terrain reads its elevation from: those in view, and the zoom of
 * the one that covers each of the terrain's tiles.
 */
export class TerrainDEMTileStrategy implements TileStrategy {
    _source: Source;
    /** The terrain's tiles as last searched for, and the view they were searched for. */
    private _terrainTiles: (Omit<TileView, 'maxContentElevation'> & {tileIDs: OverscaledTileID[]}) | undefined;

    constructor(source: Source) {
        this._source = source;
    }

    /** The size of the terrain's tiles, which the source's tiles are picked for. */
    get tileSize(): number {
        return this._source.tileSize * 2 ** TERRAIN_DELTA_ZOOM;
    }

    /**
     * The zoom of the raster-dem tile that covers a terrain tile: `TERRAIN_DELTA_ZOOM` below the terrain tile, kept
     * within the source's zoom range, so a terrain tile at the source's minzoom uses the source tile at that zoom.
     * @param tileID - the terrain tile
     * @returns the zoom, or undefined where the source has no tiles at or below the terrain tile's zoom
     */
    getSourceZoom(tileID: OverscaledTileID): number | undefined {
        const source = this._source;
        let z = Math.min(tileID.overscaledZ - TERRAIN_DELTA_ZOOM, source.maxzoom);
        if (z < source.minzoom) z = source.minzoom;
        return z <= tileID.overscaledZ ? z : undefined;
    }

    /**
     * The terrain's tiles in view, nearest to the camera first. They form the grid the terrain is drawn on, whether or
     * not the source has tiles there. The search is kept for the view until {@link resetTerrainTileIDs}.
     */
    getTerrainTileIDs(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain?: TileTerrain): OverscaledTileID[] {
        const found = this._terrainTiles;
        if (found?.projectedCamera === projectedCamera && found.worldCoordinateHelper === worldCoordinateHelper && found.terrain === terrain) return found.tileIDs;

        const tileIDs = coveringTiles(projectedCamera, worldCoordinateHelper, {
            tileSize: this.tileSize,
            minzoom: TERRAIN_MIN_ZOOM,
            maxzoom: TERRAIN_MAX_ZOOM,
            reparseOverscaled: false,
            terrain
        });
        this._terrainTiles = {projectedCamera, worldCoordinateHelper, terrain, tileIDs};
        return tileIDs;
    }

    /** Has the terrain's tiles searched for again, once the elevation they were picked with has changed. */
    resetTerrainTileIDs(): void {
        this._terrainTiles = undefined;
    }

    getTileIDs(view: TileView): PickedTiles {
        const {minzoom} = this._source;
        const tileIDs = new Map<string, OverscaledTileID>();
        for (const tileID of this._getTileIDsInView(view)) tileIDs.set(tileID.key, tileID);

        // also load parent tiles for complete rendering of 3d terrain levels
        for (const tileID of [...tileIDs.values()]) {
            const {z} = tileID.canonical;
            if (z <= minzoom) continue;
            const parent = tileID.scaledTo(z - 1);
            if (tileIDs.has(parent.key)) continue;
            tileIDs.set(parent.key, parent);
            // load very low zoom to calculate tile visibility in coveringTiles and high zoom levels correct
            const ancestor = tileID.scaledTo(Math.max(minzoom, Math.min(z, 5)));
            tileIDs.set(ancestor.key, ancestor);
        }

        return {draw: [], keep: [...tileIDs.values()]};
    }

    /**
     * The source's tiles under the terrain's tiles. A source with its own level of detail, see
     * {@link Map.setSourceTileLodParams}, has its tiles searched for by themselves.
     */
    private _getTileIDsInView({projectedCamera, worldCoordinateHelper, terrain}: TileView): OverscaledTileID[] {
        const source = this._source;
        if (source.calculateTileZoom) {
            return inBounds(source, coveringTiles(projectedCamera, worldCoordinateHelper, {
                tileSize: this.tileSize,
                minzoom: source.minzoom,
                maxzoom: source.maxzoom,
                terrain,
                calculateTileZoom: source.calculateTileZoom,
            }));
        }

        const tileIDs = this.getTerrainTileIDs(projectedCamera, worldCoordinateHelper, terrain)
            .filter((tileID) => tileID.canonical.z >= source.minzoom)
            .map((tileID) => tileID.scaledTo(Math.min(tileID.canonical.z, source.maxzoom)));
        return inBounds(source, tileIDs);
    }
}

function inBounds(source: Source, tileIDs: OverscaledTileID[]): OverscaledTileID[] {
    return source.hasTile ? tileIDs.filter((tileID) => source.hasTile(tileID)) : tileIDs;
}
