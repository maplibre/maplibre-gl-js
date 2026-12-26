import {coveringTiles, type MinMaxElevationProvider} from '../geo/projection/covering_tiles.ts';
import {getCameraMath} from '../camera/camera_math_factory.ts';
import {OverscaledTileID} from './tile_id.ts';

import type {Source} from '../source/source.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

/**
 * raster-dem tiles will load for performance the actualZoom - deltaZoom zoom-level.
 */
export const TERRAIN_DELTA_ZOOM = 1;
/** The lowest zoom of the terrain's tiles. */
const TERRAIN_MIN_ZOOM = 0;
/** The highest zoom of the terrain's tiles. */
export const TERRAIN_MAX_ZOOM = 22;

/**
 * @internal
 * The view a {@link TileStrategy} picks tiles for.
 */
export type TileView = {
    projectedCamera: ProjectedCamera;
    worldCoordinateHelper: WorldCoordinateHelper;
    /** Gives the lowest and highest elevation of the terrain the tiles are picked over, when there is a terrain. */
    elevationProvider?: MinMaxElevationProvider;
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
    /**
     * @param source - the source of the tile manager that asks
     */
    getTileIDs(source: Source, view: TileView): PickedTiles;
}

/**
 * @internal
 * Picks the tiles the layers of a source draw. The style adds it to the tile manager of each source that a layer that
 * is not hidden uses.
 */
export class LayerTileStrategy implements TileStrategy {
    private readonly _zoomLevelsToOverscale: number | undefined;

    /**
     * @param zoomLevelsToOverscale - see {@link MapOptions.zoomLevelsToOverscale}
     */
    constructor(zoomLevelsToOverscale?: number) {
        this._zoomLevelsToOverscale = zoomLevelsToOverscale;
    }

    getTileIDs(source: Source, {projectedCamera, worldCoordinateHelper, elevationProvider, maxContentElevation}: TileView): PickedTiles {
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
            elevationProvider,
            calculateTileZoom: source.calculateTileZoom,
            maxContentElevation,
        });

        return {draw: inBounds(source, tileIDs), keep: []};
    }
}

/**
 * @internal
 * Finds the terrain's tiles in view, and picks the tiles of its raster-dem source that they read their elevation from.
 */
export class TerrainDEMTileStrategy implements TileStrategy {
    /** The size of the terrain's tiles. */
    readonly tileSize: number;
    /** The terrain's elevations, which tell how far up into the view each of its tiles reaches. */
    private readonly _elevationProvider: MinMaxElevationProvider | undefined;
    /** The terrain's tiles as last searched for, and the view they were searched for. */
    private _found: {projectedCamera: ProjectedCamera; worldCoordinateHelper: WorldCoordinateHelper; tileIDs: OverscaledTileID[]} | undefined;

    /**
     * @param demTileSize - the size of the tiles of the terrain's raster-dem source
     * @param elevationProvider - the terrain's elevations, without which the tiles are searched for as on a flat map
     */
    constructor(demTileSize: number, elevationProvider?: MinMaxElevationProvider) {
        this.tileSize = demTileSize * 2 ** TERRAIN_DELTA_ZOOM;
        this._elevationProvider = elevationProvider;
    }

    /**
     * The terrain's tiles in view, nearest to the camera first, whether or not its raster-dem source has tiles there.
     * The search is kept for the view until {@link reset}.
     */
    getTerrainTileIDs(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper): OverscaledTileID[] {
        const found = this._found;
        if (found?.projectedCamera === projectedCamera && found.worldCoordinateHelper === worldCoordinateHelper) return found.tileIDs;

        const tileIDs = coveringTiles(projectedCamera, worldCoordinateHelper, {
            tileSize: this.tileSize,
            minzoom: TERRAIN_MIN_ZOOM,
            maxzoom: TERRAIN_MAX_ZOOM,
            reparseOverscaled: false,
            elevationProvider: this._elevationProvider
        });
        this._found = {projectedCamera, worldCoordinateHelper, tileIDs};
        return tileIDs;
    }

    /** Has the terrain's tiles searched for again, once the elevation they were picked with has changed. */
    reset(): void {
        this._found = undefined;
    }

    getTileIDs(source: Source, view: TileView): PickedTiles {
        const {minzoom} = source;
        const tileIDs = new Map<string, OverscaledTileID>();
        for (const tileID of this._getTileIDsInView(source, view)) tileIDs.set(tileID.key, tileID);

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
    private _getTileIDsInView(source: Source, {projectedCamera, worldCoordinateHelper, elevationProvider}: TileView): OverscaledTileID[] {
        if (source.calculateTileZoom) {
            return inBounds(source, coveringTiles(projectedCamera, worldCoordinateHelper, {
                tileSize: this.tileSize,
                minzoom: source.minzoom,
                maxzoom: source.maxzoom,
                elevationProvider,
                calculateTileZoom: source.calculateTileZoom,
            }));
        }

        const tileIDs = this.getTerrainTileIDs(projectedCamera, worldCoordinateHelper)
            .filter((tileID) => tileID.canonical.z >= source.minzoom)
            .map((tileID) => tileID.scaledTo(Math.min(tileID.canonical.z, source.maxzoom)));
        return inBounds(source, tileIDs);
    }
}

function inBounds(source: Source, tileIDs: OverscaledTileID[]): OverscaledTileID[] {
    return source.hasTile ? tileIDs.filter((tileID) => source.hasTile(tileID)) : tileIDs;
}
