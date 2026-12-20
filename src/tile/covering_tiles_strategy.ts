import {coveringTiles, type MinMaxElevationProvider} from '../geo/projection/covering_tiles.ts';
import {getCameraMath} from '../camera/camera_math_factory.ts';
import {OverscaledTileID} from './tile_id.ts';

import type {Source} from '../source/source.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

/**
 * @internal
 * The view a {@link CoveringTilesStrategy} picks tiles for.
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
 * The tiles a {@link CoveringTilesStrategy} picks. All of them are loaded and kept.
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
export interface CoveringTilesStrategy {
    getTileIDs(view: TileView): PickedTiles;
}

/**
 * @internal
 * Picks the tiles the layers of a source draw. The style adds it to the source's tile manager while a layer that is not
 * hidden uses the source.
 */
export class LayerTileStrategy implements CoveringTilesStrategy {
    private readonly _source: Source;
    private readonly _zoomLevelsToOverscale: number | undefined;

    /**
     * @param zoomLevelsToOverscale - see {@link MapOptions.zoomLevelsToOverscale}
     */
    constructor(source: Source, zoomLevelsToOverscale?: number) {
        this._source = source;
        this._zoomLevelsToOverscale = zoomLevelsToOverscale;
    }

    getTileIDs({projectedCamera, worldCoordinateHelper, elevationProvider, maxContentElevation}: TileView): PickedTiles {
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
            elevationProvider,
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
 * Picks the tiles of a raster-dem source that the terrain reads its elevation from.
 */
export class TerrainDEMTileStrategy implements CoveringTilesStrategy {
    private readonly _source: Source;
    /** The terrain's grid as last searched for, and the view it was searched for. */
    private _terrainGrid: (Omit<TileView, 'maxContentElevation'> & {tileIDs: OverscaledTileID[]}) | undefined;

    constructor(source: Source) {
        this._source = source;
    }

    /** The size of the terrain's tiles, which the source's tiles are picked for. */
    get tileSize(): number {
        return this._source.tileSize * 2 ** TERRAIN_DELTA_ZOOM;
    }

    /**
     * The grid the terrain is drawn on: the terrain's tiles in view, nearest to the camera first, whether or not the
     * source has tiles there. The search is kept for the view until {@link resetTerrainGrid}.
     */
    getTerrainGrid(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, elevationProvider?: MinMaxElevationProvider): OverscaledTileID[] {
        const found = this._terrainGrid;
        if (found?.projectedCamera === projectedCamera && found.worldCoordinateHelper === worldCoordinateHelper && found.elevationProvider === elevationProvider) return found.tileIDs;

        const tileIDs = coveringTiles(projectedCamera, worldCoordinateHelper, {
            tileSize: this.tileSize,
            minzoom: TERRAIN_MIN_ZOOM,
            maxzoom: TERRAIN_MAX_ZOOM,
            reparseOverscaled: false,
            elevationProvider
        });
        this._terrainGrid = {projectedCamera, worldCoordinateHelper, elevationProvider, tileIDs};
        return tileIDs;
    }

    /** Has the terrain's grid searched for again, once the elevation it was picked with has changed. */
    resetTerrainGrid(): void {
        this._terrainGrid = undefined;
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
    private _getTileIDsInView({projectedCamera, worldCoordinateHelper, elevationProvider}: TileView): OverscaledTileID[] {
        const source = this._source;
        if (source.calculateTileZoom) {
            return inBounds(source, coveringTiles(projectedCamera, worldCoordinateHelper, {
                tileSize: this.tileSize,
                minzoom: source.minzoom,
                maxzoom: source.maxzoom,
                elevationProvider,
                calculateTileZoom: source.calculateTileZoom,
            }));
        }

        const tileIDs = this.getTerrainGrid(projectedCamera, worldCoordinateHelper, elevationProvider)
            .filter((tileID) => tileID.canonical.z >= source.minzoom)
            .map((tileID) => tileID.scaledTo(Math.min(tileID.canonical.z, source.maxzoom)));
        return inBounds(source, tileIDs);
    }
}

function inBounds(source: Source, tileIDs: OverscaledTileID[]): OverscaledTileID[] {
    return source.hasTile ? tileIDs.filter((tileID) => source.hasTile(tileID)) : tileIDs;
}
