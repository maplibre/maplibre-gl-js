import {OverscaledTileID} from '../tile/tile_id.ts';
import {getTerrainSourceZoom, getTerrainTileSize} from '../tile/tile_strategy.ts';
import {coveringTiles} from '../geo/projection/covering_tiles.ts';
import {EXTENT} from '../data/extent.ts';
import {isInBoundsForZoomLngLat} from '../util/world_bounds.ts';
import {TerrainCoverage, type TerrainCoverageIndex} from './terrain_coverage.ts';
import {mercatorWorldCoordinateHelper} from '../geo/mercator_coordinate.ts';

import type {LngLat} from '../geo/lng_lat.ts';
import type {Tile} from '../tile/tile.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {TerrainSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {MapStore} from '../store/map_state.ts';
import type {MapSourceDataEvent} from '../ui/events.ts';
import type {Subscription} from '../util/util.ts';

/**
 * @internal
 * Where the DEM data under a location stands, see {@link Terrain.getElevationAndDEMStateForLngLat}:
 * - `loaded`: it has loaded.
 * - `loading`: none has loaded yet, but it can still arrive.
 * - `none`: none has loaded and none will: the location is outside the source's bounds or zoom range, or its tile
 * failed to load.
 */
export type DEMState = 'loaded' | 'loading' | 'none';

/** The lowest and highest elevation in a tile, including the terrain's exaggeration, or null where no DEM data has loaded for it. */
type MinMaxElevation = {
    minElevation: number | null;
    maxElevation: number | null;
};

/**
 * @internal
 * The elevation of the map's terrain, read from the tiles of its raster-dem source: for the camera, the symbol
 * placement and everything else that puts something on the ground.
 */
export class Terrain {
    /** The terrain's tiles in view, nearest to the camera first. */
    _tileIDs: OverscaledTileID[] = [];
    _tileKeys: Set<string> = new Set();
    /**
     * minimum zoomlevel to render the terrain.
     */
    minzoom: number;
    /**
     * maximum zoomlevel to render the terrain.
     */
    maxzoom: number;
    /**
     * render-to-texture tileSize in scene.
     */
    tileSize: number;
    /**
     * the TerrainSpecification object passed to this instance
     */
    readonly options: TerrainSpecification;
    /**
     * multiplicator for the elevation. Used to make terrain more "extreme".
     */
    readonly exaggeration: number;
    /** The lowest and highest elevation of each tile asked for since the DEM data last changed, by tile key. */
    _minMaxElevationCache: Map<string, MinMaxElevation>;
    /**
     * For each of the terrain's tiles, the raster-dem tile that covers it and the source zoom it was scaled to, which
     * changes once the source has loaded its zoom range.
     */
    _demTileIDs: Record<string, {zoom: number; tileID: OverscaledTileID}> = {};
    /** The drawn tiles' DEM data as sampled on the CPU, see {@link TerrainCoverage}. */
    coverage: TerrainCoverage;
    /** Reads the lng/lat to world mapping of the map's projection, which the map can switch while the terrain is on. */
    private readonly _getWorldCoordinateHelper: () => WorldCoordinateHelper;
    /** The tile manager of the terrain's raster-dem source. */
    private readonly _demTileManager: TileManager;
    /** The map's store, in whose `terrain` field the terrain keeps its state, see {@link TerrainState}. */
    private readonly _store: MapStore;
    /** The terrain's subscriptions to the events of its DEM source. */
    private readonly _subscriptions: Subscription[];
    /**
     * @param store - the map's store, in which the terrain keeps its state
     * @param getWorldCoordinateHelper - reads the lng/lat to world mapping of the map's projection, mercator's by default
     */
    constructor(tileManager: TileManager, options: TerrainSpecification, store: MapStore, getWorldCoordinateHelper: () => WorldCoordinateHelper = () => mercatorWorldCoordinateHelper) {
        this._getWorldCoordinateHelper = getWorldCoordinateHelper;
        this._demTileManager = tileManager;
        this._store = store;
        this.minzoom = 0;
        this.maxzoom = 22;
        this.tileSize = getTerrainTileSize(tileManager.getSource());
        this._subscriptions = [tileManager.on('data', (event) => this._onDEMSourceData(event))];
        this.options = options;
        this.exaggeration = typeof options.exaggeration === 'number' ? options.exaggeration : 1.0;
        this._minMaxElevationCache = new Map();
        this.coverage = new TerrainCoverage((tileID, searchForDEM) => this.getDEMTile(tileID, searchForDEM), this.exaggeration, () => this._worldCoordinateHelper);
    }

    destroy(): void {
        for (const subscription of this._subscriptions) subscription.unsubscribe();
    }

    /**
     * Finds the terrain's tiles in view.
     * @param projectedCamera - the camera the scene is seen with
     * @param worldCoordinateHelper - the world mapping the camera was projected with
     */
    update(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper): void {
        const tileIDs = coveringTiles(projectedCamera, worldCoordinateHelper, {
            tileSize: this.tileSize,
            minzoom: this.minzoom,
            maxzoom: this.maxzoom,
            reparseOverscaled: false,
            terrain: this
        });
        const keys = new Set<string>();
        let changed = false;
        for (const tileID of tileIDs) {
            keys.add(tileID.key);
            changed ||= !this._tileKeys.has(tileID.key);
        }
        changed ||= keys.size !== this._tileKeys.size;
        this._tileIDs = tileIDs;
        this._tileKeys = keys;
        if (!changed) return;

        // The cached samplers and coverage index are only valid for the tile set they were built from.
        this.coverage.setTileIDs(tileIDs);
        this.resetElevationCache();
    }

    /**
     * @returns the terrain's tiles in view, nearest to the camera first
     */
    getTileIDs(): OverscaledTileID[] {
        return this._tileIDs;
    }

    /**
     * Resets the elevation cache when the DEM source has new data, and raises the terrain's DEM revision in the map's
     * store when one of its tiles has loaded, see {@link TerrainState.demRevision}.
     */
    private _onDEMSourceData(event: MapSourceDataEvent): void {
        this.resetElevationCache();
        if (event.tile) this._store.setState((state) => ({terrain: {...state.terrain, demRevision: state.terrain.demRevision + 1}}));
    }

    /**
     * Finds the raster-dem tile that covers one of the terrain's tiles, in view or in the out of view cache.
     * @param tileID - the terrain tile
     * @param searchForDEM - Optional parameter to search for (parent) source tiles with loaded dem.
     * @returns the tile
     */
    getDEMTile(tileID: OverscaledTileID, searchForDEM?: boolean): Tile | undefined {
        const source = this._demTileManager.getSource();
        let z = getTerrainSourceZoom(source, tileID);
        if (z === undefined) return undefined;
        if (this._demTileIDs[tileID.key]?.zoom !== z) this._demTileIDs[tileID.key] = {zoom: z, tileID: tileID.scaledTo(z)};
        let tile = this._demTileManager.findTile(this._demTileIDs[tileID.key].tileID);
        // during tile-loading phase look if parent tiles (with loaded dem) are available.
        if (!tile?.dem && searchForDEM) {
            while (z >= source.minzoom && !tile?.dem)
                tile = this._demTileManager.findTile(tileID.scaledTo(z--));
        }
        return tile;
    }

    /**
     * Whether DEM data can still arrive for one of the terrain's tiles that has none: the raster-dem tile covering it
     * lies within the source's zoom range and bounds, and has not failed to load.
     * @param tileID - the terrain tile
     * @returns false where the source will not serve DEM data for the tile
     */
    isWaitingForDEMTile(tileID: OverscaledTileID): boolean {
        const source = this._demTileManager.getSource();
        const z = getTerrainSourceZoom(source, tileID);
        if (z === undefined) return false;
        const sourceTileID = tileID.scaledTo(z);
        if (source.hasTile && !source.hasTile(sourceTileID)) return false;
        return this._demTileManager.findTile(sourceTileID)?.state !== 'errored';
    }

    /**
     * Get the elevation-value from original dem-data for a given tile-coordinate.
     * Coordinates that fall outside `[0, extent)` are normalized to the
     * appropriate neighbor tile before lookup.
     * @param tileID - the tile to get the elevation for
     * @param x - x coordinate relative to the tile, may be outside `[0, extent)`
     * @param y - y coordinate relative to the tile, may be outside `[0, extent)`
     * @param extent - optional, default 8192
     * @returns the elevation
     */
    getDEMElevation(tileID: OverscaledTileID, x: number, y: number, extent: number = EXTENT): number {
        const normalized = tileID.normalizeCoordinates(x, y, extent);
        if (!normalized) return 0;

        const sampler = this.coverage.getSampler(normalized.tileID);
        return sampler ? sampler(normalized.x, normalized.y, extent) : 0;
    }

    /**
     * Get the elevation for given {@link LngLat} in respect of exaggeration.
     * @param lnglat - the location
     * @param zoom - the zoom, use {@link getElevationForLngLat} if you don't want a specific zoom level, but more accurate results.
     * @returns the elevation
     */
    getElevationForLngLatZoom(lnglat: LngLat, zoom: number): number {
        const worldCoordinateHelper = this._worldCoordinateHelper;
        if (!isInBoundsForZoomLngLat(zoom, worldCoordinateHelper.wraps ? lnglat.wrap() : lnglat, worldCoordinateHelper)) return 0;
        const {tileID, worldX, worldY} = this._getOverscaledTileIDFromLngLatZoom(lnglat, zoom);
        return this.getElevation(tileID, worldX % EXTENT, worldY % EXTENT, EXTENT);
    }

    /**
     * Get the elevation for given {@link LngLat} in respect of exaggeration.
     * Where the location is covered by a rendered tile with loaded DEM data this samples the
     * rendered surface, so the result agrees with what is drawn; elsewhere it traverses up the
     * zoom levels to find the first tile with data to return. Where no DEM data has loaded it gives 0, which
     * {@link getElevationAndDEMStateForLngLat} tells apart from 0 m.
     * @param lnglat - the location
     * @param tileZoom - the camera's tile zoom, at which the terrain's tiles are loaded
     * @returns the elevation
     */
    getElevationForLngLat(lnglat: LngLat, tileZoom: number): number {
        const elevation = this.getDrawnElevationForLngLat(lnglat);
        if (elevation !== undefined) return elevation;
        return this.getElevationForLngLatZoom(lnglat, this._getFallbackZoom(tileZoom));
    }

    /**
     * Get the elevation of the terrain as drawn at the given {@link LngLat}, in respect of exaggeration, where a drawn
     * tile has DEM data there: its own, or with `ownDemOnly` false a loaded parent's drawn in its place, which can be
     * a few hundred meters off until the tile's own loads.
     * @param lnglat - the location
     * @param ownDemOnly - whether only a drawn tile's own DEM data counts
     * @returns the elevation, or undefined where no drawn tile has that DEM data
     */
    getDrawnElevationForLngLat(lnglat: LngLat, ownDemOnly: boolean = false): number | undefined {
        return this.coverage.sample(lnglat, ownDemOnly);
    }

    /**
     * {@link getElevationForLngLat} together with where the DEM data it reads stands, for a caller that has to tell the
     * 0 it gives for want of DEM data apart from 0 m. DEM data has loaded where a drawn tile or the tile it falls back
     * to has it, its own or a loaded parent's, and any elevation other than 0 comes from loaded DEM data.
     * @param lnglat - the location
     * @param tileZoom - the camera's tile zoom, which {@link getElevationForLngLat} is given
     * @returns the elevation, and the state of the DEM data there
     */
    getElevationAndDEMStateForLngLat(lnglat: LngLat, tileZoom: number): {elevation: number; demState: DEMState} {
        const elevation = this.getElevationForLngLat(lnglat, tileZoom);
        if (elevation !== 0 || this.getDrawnElevationForLngLat(lnglat) !== undefined) return {elevation, demState: 'loaded'};
        const zoom = this._getFallbackZoom(tileZoom);
        const worldCoordinateHelper = this._worldCoordinateHelper;
        if (!isInBoundsForZoomLngLat(zoom, worldCoordinateHelper.wraps ? lnglat.wrap() : lnglat, worldCoordinateHelper)) return {elevation, demState: 'none'};
        const {tileID} = this._getOverscaledTileIDFromLngLatZoom(lnglat, zoom);
        if (this.getDEMTile(tileID, true)?.dem) return {elevation, demState: 'loaded'};
        return {elevation, demState: this.isWaitingForDEMTile(tileID) ? 'loading' : 'none'};
    }

    /**
     * The zoom {@link getElevationForLngLat} passes to {@link getElevationForLngLatZoom} where no drawn tile has DEM
     * data: the camera's tile zoom, where the terrain's tiles are loaded.
     */
    private _getFallbackZoom(tileZoom: number): number {
        return Math.min(tileZoom, this.maxzoom);
    }

    /**
     * Get the elevation for given coordinate in respect of exaggeration.
     * @param tileID - the tile id
     * @param x - x coordinate relative to the tile, may be outside `[0, extent)`
     * @param y - y coordinate relative to the tile, may be outside `[0, extent)`
     * @param extent - optional, default 8192
     * @returns the elevation
     */
    getElevation(tileID: OverscaledTileID, x: number, y: number, extent: number = EXTENT): number {
        return this.getDEMElevation(tileID, x, y, extent) * this.exaggeration;
    }

    /**
     * Clear what the terrain keeps of its DEM data: the CPU samplers of the drawn tiles, which may retain a previously
     * selected DEM tile, and the lowest and highest elevation of each tile.
     * @internal
     */
    resetElevationCache(): void {
        this.coverage.reset();
        this._minMaxElevationCache.clear();
    }

    /**
     * Index of the tiles the terrain currently renders, for sampling the terrain surface on the CPU.
     * @returns the index, or null when no terrain tile is renderable
     */
    getCoverageIndex(): TerrainCoverageIndex | null {
        return this.coverage.getIndex();
    }

    getMinTileElevationForLngLatZoom(lnglat: LngLat, zoom: number): number {
        const worldCoordinateHelper = this._worldCoordinateHelper;
        if (!isInBoundsForZoomLngLat(zoom, worldCoordinateHelper.wraps ? lnglat.wrap() : lnglat, worldCoordinateHelper)) return 0;
        const {tileID} = this._getOverscaledTileIDFromLngLatZoom(lnglat, zoom);
        return this.getMinMaxElevation(tileID).minElevation ?? 0;
    }

    /**
     * Get the minimum and maximum elevation contained in a tile. This includes any
     * exaggeration included in the terrain. They are kept until {@link Terrain.resetElevationCache}.
     *
     * @param tileID - ID of the tile to be used as a source for the min/max elevation
     * @returns the minimum and maximum elevation found in the tile, including the terrain's
     * exaggeration
     */
    getMinMaxElevation(tileID: OverscaledTileID): MinMaxElevation {
        let minMax = this._minMaxElevationCache.get(tileID.key);
        if (minMax) return minMax;

        const tile = this.getDEMTile(tileID, true);
        minMax = {minElevation: null, maxElevation: null};
        if (tile?.dem) {
            minMax.minElevation = tile.dem.min * this.exaggeration;
            minMax.maxElevation = tile.dem.max * this.exaggeration;
        }
        this._minMaxElevationCache.set(tileID.key, minMax);
        return minMax;
    }

    /**
     * The lng/lat to world mapping of the map's projection.
     */
    private get _worldCoordinateHelper(): WorldCoordinateHelper {
        return this._getWorldCoordinateHelper();
    }

    _getOverscaledTileIDFromLngLatZoom(lnglat: LngLat, zoom: number): { tileID: OverscaledTileID; worldX: number; worldY: number} {
        const worldCoordinateHelper = this._worldCoordinateHelper;
        const location = worldCoordinateHelper.wraps ? lnglat.wrap() : lnglat;
        const worldCoordinate = worldCoordinateHelper.worldFromLngLat(location.lng, location.lat);
        const worldSize = (1 << zoom) * EXTENT;
        const worldX = worldCoordinate.x * worldSize;
        const worldY = worldCoordinate.y * worldSize;
        const tileX = Math.floor(worldX / EXTENT), tileY = Math.floor(worldY / EXTENT);
        const tileID = new OverscaledTileID(zoom, 0, zoom, tileX, tileY);
        return {
            tileID,
            worldX,
            worldY
        };
    }
}
