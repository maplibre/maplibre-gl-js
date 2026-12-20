import {OverscaledTileID} from '../tile/tile_id.ts';
import {Tile} from '../tile/tile.ts';
import {TerrainDEMTileStrategy} from '../tile/covering_tiles_strategy.ts';
import {TERRAIN_DELTA_ZOOM, TERRAIN_MAX_ZOOM, TERRAIN_MIN_ZOOM, TerrainGrid} from '../tile/terrain_grid.ts';
import {ElevationProvider} from '../tile/elevation_provider.ts';
import {EXTENT} from '../data/extent.ts';
import {TerrainDrawnSurface, type DrawnSurfaceTile} from './terrain_drawn_surface.ts';
import {isInBoundsForZoomLngLat} from '../util/world_bounds.ts';
import {mercatorWorldCoordinateHelper} from '../geo/mercator_coordinate.ts';
import {getTerrainSkirtLength, type TerrainData, type TerrainGPUResources} from '../webgl/terrain_gpu_resources.ts';

import type {LngLat} from '../geo/lng_lat.ts';
import type {Mesh} from './mesh.ts';
import type {IRenderToTexture} from './render_to_texture_interface.ts';
import type {Framebuffer} from '../webgl/framebuffer.ts';
import type {DEMState, DrawnSurface} from '../camera/camera_terrain_utils.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {MinMaxElevation} from '../geo/projection/covering_tiles.ts';
import type {Source} from '../source/source.ts';
import type {TerrainSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';
import type {MapStore} from '../store/map_state.ts';
import type {MapSourceDataEvent} from '../ui/events.ts';
import type {Subscription} from '../util/util.ts';

/** Keeps the elevation bracket non-degenerate when the terrain is entirely flat, such as unloaded DEMs. */
const BRACKET_PADDING_M = 10;

/**
 * @internal
 * What {@link Terrain.tileManager} gives.
 */
type DeprecatedTerrainTiles = {
    /** The tile manager of the terrain's raster-dem source. */
    tileManager: TileManager;
    /** The lowest zoom of the terrain's tiles. */
    minzoom: number;
    /** The highest zoom of the terrain's tiles. */
    maxzoom: number;
    /** See {@link Terrain.tileSize}. */
    tileSize: number;
    /** How many zooms below a terrain tile its raster-dem tile is. */
    deltaZoom: number;
    getSource: () => Source;
    /** See {@link ElevationProvider.getDEMTile}, and with `searchForDEM` {@link ElevationProvider.getDEMTileOrParent}. */
    getSourceTile: (tileID: OverscaledTileID, searchForDEM?: boolean) => Tile | undefined;
    /** The terrain's tiles in view, which carry their ID and size and no data. */
    getRenderableTiles: () => Tile[];
    /** See {@link IRenderToTexture.release}. */
    releaseRTT: (tileID: OverscaledTileID) => void;
    /** See {@link IRenderToTexture.release}. */
    releaseAllRTT: () => void;
};

/**
 * @internal
 * What draws the terrain, which the terrain's deprecated drawing members forward to.
 */
type DeprecatedTerrainRenderers = {
    terrainGPUResources: TerrainGPUResources | null;
    renderToTexture: IRenderToTexture | null;
};

/**
 * @internal
 * The elevation of the map's terrain, read from the tiles of its raster-dem source: of the terrain as drawn, for the
 * camera, the markers and whatever else has to agree with the terrain on the screen, and of any tile or zoom.
 */
export class Terrain {
    /** Reads the elevation of the terrain's tiles from its raster-dem source. */
    readonly elevationProvider: ElevationProvider;
    /** The size of the terrain's tiles, see {@link TerrainGrid.tileSize}. */
    readonly tileSize: number;
    /**
     * the TerrainSpecification object passed to this instance
     */
    readonly options: TerrainSpecification;
    /**
     * multiplicator for the elevation. Used to make terrain more "extreme".
     */
    readonly exaggeration: number;
    /**
     * @deprecated Has no effect, and will be removed in the next major version.
     */
    qualityFactor: number = 2;
    /** The terrain's tiles in view as of the last {@link update}, which are drawn. */
    private _tileIDs: OverscaledTileID[] = [];
    private _tileKeys: Set<string> = new Set();
    /**
     * The surface the drawn tiles make, sampled on the CPU from their DEM data, a loaded parent's where the tile's own
     * has not loaded. It is built on first use and kept until {@link resetElevationCache}. undefined means not built
     * yet; null that no tile is drawn.
     */
    private _drawnSurface: TerrainDrawnSurface | null | undefined;
    /** Reads the lng/lat to world mapping of the map's projection, which the map can switch while the terrain is on. */
    private readonly _getWorldCoordinateHelper: () => WorldCoordinateHelper;
    /** Reads what draws the terrain at the time, which a restored WebGL context replaces. */
    private readonly _getRenderers: () => DeprecatedTerrainRenderers;
    /** The tile manager of the terrain's raster-dem source. */
    private readonly _demTileManager: TileManager;
    /** The grid the terrain is drawn on. */
    private readonly _grid: TerrainGrid;
    /** Picks the tiles the terrain reads, which its raster-dem source loads and keeps for it until {@link destroy}. */
    private readonly _demTileStrategy: TerrainDEMTileStrategy;
    /** The map's store, in whose `terrain` field the terrain keeps its state, see {@link TerrainState}. */
    private readonly _store: MapStore;
    /** The terrain's subscriptions to the events of its DEM source. */
    private readonly _subscriptions: Subscription[];
    /**
     * @param store - the map's store, in which the terrain keeps its state
     * @param getWorldCoordinateHelper - reads the lng/lat to world mapping of the map's projection, mercator's by default
     * @param getRenderers - reads what draws the terrain, for the terrain's deprecated drawing members
     */
    constructor(
        tileManager: TileManager,
        options: TerrainSpecification,
        store: MapStore,
        getWorldCoordinateHelper: () => WorldCoordinateHelper = () => mercatorWorldCoordinateHelper,
        getRenderers: () => DeprecatedTerrainRenderers = () => ({terrainGPUResources: null, renderToTexture: null})
    ) {
        this._getWorldCoordinateHelper = getWorldCoordinateHelper;
        this._getRenderers = getRenderers;
        this._demTileManager = tileManager;
        this._store = store;
        this.options = options;
        this.exaggeration = typeof options.exaggeration === 'number' ? options.exaggeration : 1.0;
        this.elevationProvider = new ElevationProvider(tileManager, this.exaggeration);
        this._grid = new TerrainGrid(tileManager.getSource().tileSize, this.elevationProvider);
        this.tileSize = this._grid.tileSize;
        this._demTileStrategy = new TerrainDEMTileStrategy(this._grid);
        tileManager.addStrategy(this._demTileStrategy);
        this._subscriptions = [tileManager.on('data', (event) => this._onDEMSourceData(event))];
    }

    destroy(): void {
        this._demTileManager.removeStrategy(this._demTileStrategy);
        for (const subscription of this._subscriptions) subscription.unsubscribe();
    }

    /**
     * Finds the terrain's tiles in view of a camera, which are drawn. A change of tiles resets the elevation cache,
     * which is only valid for the tiles it was built from.
     * @returns the tiles, nearest to the camera first
     */
    update(projectedCamera: ProjectedCamera): OverscaledTileID[] {
        const tileIDs = this._grid.getTileIDs(projectedCamera, this._worldCoordinateHelper);
        if (tileIDs === this._tileIDs) return tileIDs;

        const keys = new Set<string>();
        let changed = false;
        for (const tileID of tileIDs) {
            keys.add(tileID.key);
            changed ||= !this._tileKeys.has(tileID.key);
        }
        changed ||= keys.size !== this._tileKeys.size;
        this._tileKeys = keys;
        this._tileIDs = tileIDs;
        if (changed) this.resetElevationCache();
        return tileIDs;
    }

    /**
     * @deprecated Use {@link tileSize}, {@link ElevationProvider.getDEMTile} of {@link elevationProvider} and the map's raster-dem source instead; it will be removed in the next major version.
     */
    get tileManager(): DeprecatedTerrainTiles {
        return {
            tileManager: this._demTileManager,
            minzoom: TERRAIN_MIN_ZOOM,
            maxzoom: TERRAIN_MAX_ZOOM,
            tileSize: this.tileSize,
            deltaZoom: TERRAIN_DELTA_ZOOM,
            getSource: () => this._demTileManager.getSource(),
            getSourceTile: (tileID, searchForDEM) => searchForDEM ? this.elevationProvider.getDEMTileOrParent(tileID) : this.elevationProvider.getDEMTile(tileID),
            getRenderableTiles: () => this._tileIDs.map((tileID) => new Tile(tileID, this.tileSize)),
            releaseRTT: (tileID) => this._getRenderers().renderToTexture.release(tileID),
            releaseAllRTT: () => this._getRenderers().renderToTexture.release()
        };
    }

    /**
     * @deprecated Use {@link TerrainGPUResources.meshSize} of {@link Painter.terrainGPUResources} instead; it will be removed in the next major version.
     */
    get meshSize(): number {
        return this._getRenderers().terrainGPUResources.meshSize;
    }

    set meshSize(meshSize: number) {
        this._getRenderers().terrainGPUResources.meshSize = meshSize;
    }

    /**
     * @deprecated Use {@link TerrainGPUResources.getTerrainData} of {@link Painter.terrainGPUResources} instead; it will be removed in the next major version.
     */
    getTerrainData(tileID: OverscaledTileID): TerrainData {
        return this._getRenderers().terrainGPUResources.getTerrainData(tileID);
    }

    /**
     * @deprecated Use {@link TerrainGPUResources.getMesh} of {@link Painter.terrainGPUResources} instead; it will be removed in the next major version.
     */
    getTerrainMesh(tileId: OverscaledTileID, globeEnabled: boolean): Mesh {
        return this._getRenderers().terrainGPUResources.getMesh(tileId, globeEnabled);
    }

    /**
     * @deprecated Use {@link TerrainGPUResources.getDepthFramebuffer} of {@link Painter.terrainGPUResources} instead; it will be removed in the next major version.
     */
    getFramebuffer(): Framebuffer {
        return this._getRenderers().terrainGPUResources.getDepthFramebuffer();
    }

    /**
     * @deprecated Use {@link TerrainGPUResources.getHeightMapFramebuffer} of {@link Painter.terrainGPUResources} instead; it will be removed in the next major version.
     */
    getHeightMapFramebuffer(texture: WebGLTexture): Framebuffer {
        return this._getRenderers().terrainGPUResources.getHeightMapFramebuffer(texture);
    }

    /**
     * @deprecated Use {@link getTerrainSkirtLength} instead; it will be removed in the next major version.
     */
    getSkirtLength(zoom: number): number {
        return getTerrainSkirtLength(zoom, this._worldCoordinateHelper);
    }

    /**
     * Resets the elevation cache when the DEM source has new data, and raises the terrain's DEM revision in the map's
     * store when one of its tiles has loaded, see {@link TerrainState.demRevision}.
     */
    private _onDEMSourceData(event: MapSourceDataEvent): void {
        this.resetElevationCache();
        if (event.tile) this._store.setState((state) => ({terrain: {...state.terrain, demRevision: state.terrain.demRevision + 1}}));
    }

    /** See {@link ElevationProvider.getDEMElevation}. */
    getDEMElevation(tileID: OverscaledTileID, x: number, y: number, extent: number = EXTENT): number {
        return this.elevationProvider.getDEMElevation(tileID, x, y, extent);
    }

    /** See {@link ElevationProvider.getElevation}. */
    getElevation(tileID: OverscaledTileID, x: number, y: number, extent: number = EXTENT): number {
        return this.elevationProvider.getElevation(tileID, x, y, extent);
    }

    /** See {@link ElevationProvider.getMinMaxElevation}. */
    getMinMaxElevation(tileID: OverscaledTileID): MinMaxElevation {
        return this.elevationProvider.getMinMaxElevation(tileID);
    }

    /**
     * Get the elevation for given {@link LngLat} in respect of exaggeration.
     * @param lnglat - the location
     * @param zoom - the zoom, use {@link getElevationForLngLat} if you don't want a specific zoom level, but more accurate results.
     * @returns the elevation
     */
    getElevationForLngLatZoom(lnglat: LngLat, zoom: number): number {
        const position = this._findTileAt(lnglat, zoom);
        return position ? this.getElevation(position.tileID, position.worldX % EXTENT, position.worldY % EXTENT, EXTENT) : 0;
    }

    /**
     * The elevation at a location, in respect of exaggeration. Where a drawn tile with loaded DEM data covers the
     * location this samples the surface as drawn, so the result agrees with the screen; elsewhere it goes up the zoom
     * levels to the first tile with data. Where no DEM data has loaded it gives 0, which
     * {@link getElevationAndDEMStateForLngLat} tells apart from 0 m.
     * @param tileZoom - the camera's tile zoom, at which the terrain's tiles are loaded
     */
    getElevationForLngLat(lnglat: LngLat, tileZoom: number): number {
        const elevation = this.getDrawnElevationForLngLat(lnglat);
        if (elevation !== undefined) return elevation;
        return this.getElevationForLngLatZoom(lnglat, getFallbackZoom(tileZoom));
    }

    /**
     * The elevation of the terrain as drawn at a location, in respect of exaggeration, or undefined where no drawn tile
     * has DEM data there: its own, or a loaded parent's drawn in its place, which can be a few hundred meters off until
     * the tile's own loads.
     * @param ownDemOnly - whether only a drawn tile's own DEM data counts, false by default
     */
    getDrawnElevationForLngLat(lnglat: LngLat, ownDemOnly: boolean = false): number | undefined {
        const surface = this._getDrawnSurface();
        if (!surface) return undefined;
        const worldCoordinateHelper = this._worldCoordinateHelper;
        const {x, y} = worldCoordinateHelper.worldFromLngLat(lnglat.lng, lnglat.lat);
        const sample = surface.sampleAt(x, y, worldCoordinateHelper.wraps);
        return (ownDemOnly ? sample.ownDem : sample.demLoaded) ? sample.elevation : undefined;
    }

    /**
     * {@link getElevationForLngLat} together with where the DEM data it reads stands. DEM data has loaded where a drawn
     * tile or the tile it falls back to has it, its own or a loaded parent's, and any elevation other than 0 comes from
     * loaded DEM data.
     */
    getElevationAndDEMStateForLngLat(lnglat: LngLat, tileZoom: number): {elevation: number; demState: DEMState} {
        const elevation = this.getElevationForLngLat(lnglat, tileZoom);
        if (elevation !== 0 || this.getDrawnElevationForLngLat(lnglat) !== undefined) return {elevation, demState: 'loaded'};
        return {elevation, demState: this._getDEMStateForLngLatZoom(lnglat, getFallbackZoom(tileZoom))};
    }

    /**
     * Where the DEM data under the given {@link LngLat} stands at a zoom: whether the terrain's tile there has DEM
     * data, its own or a loaded parent's, and whether it can still arrive where it has none.
     * @param lnglat - the location
     * @param zoom - the zoom of the terrain's tile
     * @returns the state of the DEM data there
     */
    private _getDEMStateForLngLatZoom(lnglat: LngLat, zoom: number): DEMState {
        const tileID = this._findTileAt(lnglat, zoom)?.tileID;
        if (!tileID) return 'none';
        if (this.elevationProvider.getDEMTileOrParent(tileID)?.dem) return 'loaded';
        return this.elevationProvider.isWaitingForDEMTile(tileID) ? 'loading' : 'none';
    }

    /**
     * Clears what is kept of the terrain's DEM data, see {@link ElevationProvider.reset}, and the surface and the tiles
     * in view found with it.
     * @internal
     */
    resetElevationCache(): void {
        this.elevationProvider.reset();
        this._grid.reset();
        this._drawnSurface = undefined;
    }

    /** The surface as drawn, or null when no terrain tile is drawn. It is a snapshot: read it again on the next frame. */
    getDrawnSurface(): DrawnSurface | null {
        return this._getDrawnSurface();
    }

    private _getDrawnSurface(): TerrainDrawnSurface | null {
        if (this._drawnSurface === undefined) this._drawnSurface = this._buildDrawnSurface();
        return this._drawnSurface;
    }

    private _buildDrawnSurface(): TerrainDrawnSurface | null {
        const zooms = new Set<number>();
        const tiles = new Map<string, DrawnSurfaceTile>();
        let minElevation = 0;
        let maxElevation = 0;

        for (const tileID of this._tileIDs) {
            const {canonical, wrap} = tileID;
            zooms.add(canonical.z);
            tiles.set(`${wrap}/${canonical.z}/${canonical.x}/${canonical.y}`, {
                sampler: this.elevationProvider.getElevationSampler(tileID),
                ownDem: !!this.elevationProvider.getDEMTile(tileID)?.dem
            });
            const minMax = this.elevationProvider.getMinMaxElevation(tileID);
            minElevation = Math.min(minElevation, minMax.minElevation ?? 0);
            maxElevation = Math.max(maxElevation, minMax.maxElevation ?? 0);
        }

        if (tiles.size === 0) return null;
        return new TerrainDrawnSurface(tiles, zooms, minElevation - BRACKET_PADDING_M, maxElevation + BRACKET_PADDING_M, this.exaggeration);
    }

    /** The lowest elevation of the terrain's tile at a location and zoom, in respect of exaggeration, 0 where no DEM data has loaded for it. */
    getMinTileElevationForLngLatZoom(lnglat: LngLat, zoom: number): number {
        const tileID = this._findTileAt(lnglat, zoom)?.tileID;
        return tileID ? this.getMinMaxElevation(tileID).minElevation ?? 0 : 0;
    }

    /**
     * The lng/lat to world mapping of the map's projection.
     */
    private get _worldCoordinateHelper(): WorldCoordinateHelper {
        return this._getWorldCoordinateHelper();
    }

    /** The terrain's tile at a location and zoom, or undefined where the location lies outside the world. */
    private _findTileAt(lnglat: LngLat, zoom: number): {tileID: OverscaledTileID; worldX: number; worldY: number} | undefined {
        const worldCoordinateHelper = this._worldCoordinateHelper;
        const location = worldCoordinateHelper.wraps ? lnglat.wrap() : lnglat;
        if (!isInBoundsForZoomLngLat(zoom, location, worldCoordinateHelper)) return undefined;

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

/**
 * The zoom {@link Terrain.getElevationForLngLat} passes to {@link Terrain.getElevationForLngLatZoom} where no drawn
 * tile has DEM data: the camera's tile zoom, where the terrain's tiles are loaded.
 */
function getFallbackZoom(tileZoom: number): number {
    return Math.min(tileZoom, TERRAIN_MAX_ZOOM);
}
