import {OverscaledTileID} from '../tile/tile_id.ts';
import {TerrainDEMTileStrategy} from '../tile/tile_strategy.ts';
import {EXTENT} from '../data/extent.ts';
import {getTerrainTileIDs, TERRAIN_MAX_ZOOM} from './terrain_tiles.ts';
import {sampleAt, type TerrainCoverageIndex, type TerrainElevationSampler} from './terrain_coverage.ts';
import {isInBoundsForZoomLngLat} from '../util/world_bounds.ts';
import {mercatorWorldCoordinateHelper} from '../geo/mercator_coordinate.ts';
import {getTerrainSkirtLength, type TerrainData, type TerrainGPUResources} from '../webgl/terrain_gpu_resources.ts';

import type {LngLat} from '../geo/lng_lat.ts';
import type {Mesh} from './mesh.ts';
import type {Framebuffer} from '../webgl/framebuffer.ts';
import type {Tile} from '../tile/tile.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {TerrainSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';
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

/**
 * Offset, in DEM pixels, from a tile coordinate scaled by `dim` to the pixel index `DEMData.sampleBilinear` expects.
 * DEM pixel `i` describes the cell centred at tile coordinate `(i + 0.5) / dim`, the same placement hillshade and
 * color-relief use, so a sample between two cell centres interpolates the pixels on either side of it.
 */
const DEM_CELL_CENTER_OFFSET = -0.5;

/** Keeps the elevation bracket non-degenerate when the terrain is entirely flat, such as unloaded DEMs. */
const BRACKET_PADDING_M = 10;

/** The lowest and highest elevation in a tile, including the terrain's exaggeration, or null where no DEM data has loaded for it. */
type MinMaxElevation = {
    minElevation: number | null;
    maxElevation: number | null;
};

/**
 * @internal
 * The elevation of the map's terrain, read from the tiles of its raster-dem source: of the terrain as drawn, for the
 * camera, the markers and whatever else has to agree with the terrain on the screen, and of any tile or zoom.
 */
export class Terrain {
    /** The size of the terrain's tiles, see {@link TerrainDEMTileStrategy.tileSize}. */
    readonly tileSize: number;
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
    /** What draws the terrain, which the terrain's deprecated drawing members forward to. */
    _gpuResources: TerrainGPUResources | null = null;
    /**
     * @deprecated Has no effect, and will be removed in the next major version.
     */
    qualityFactor: number = 2;
    /** The elevation samplers of the tiles asked for since the DEM data last changed, by tile key. */
    private _samplerCache = new Map<string, TerrainElevationSampler>();
    /** The terrain's tiles in view as of the last {@link update}, which are drawn. */
    private _tileIDs: OverscaledTileID[] = [];
    private _tileKeys: Set<string> = new Set();
    /**
     * The drawn tiles' DEM data as sampled on the CPU: an index of their elevation samplers, built on first use and
     * kept until {@link resetElevationCache}, in two views: every drawn tile's DEM data, a loaded parent's where the
     * tile's own has not loaded, or only the tiles' own. undefined means not built yet; null that no tile is drawn.
     */
    private _coverageIndex: TerrainCoverageIndex | null | undefined;
    private _ownDemCoverageIndex: TerrainCoverageIndex | null | undefined;
    private readonly _findTileIDs: typeof getTerrainTileIDs;
    /** Reads the lng/lat to world mapping of the map's projection, which the map can switch while the terrain is on. */
    private readonly _getWorldCoordinateHelper: () => WorldCoordinateHelper;
    /** The tile manager of the terrain's raster-dem source. */
    private readonly _demTileManager: TileManager;
    /** Picks the tiles the terrain reads, which its raster-dem source loads and keeps for it until {@link destroy}. */
    private readonly _demTileStrategy: TerrainDEMTileStrategy;
    /** The map's store, in whose `terrain` field the terrain keeps its state, see {@link TerrainState}. */
    private readonly _store: MapStore;
    /** The terrain's subscriptions to the events of its DEM source. */
    private readonly _subscriptions: Subscription[];
    /**
     * @param store - the map's store, in which the terrain keeps its state
     * @param getWorldCoordinateHelper - reads the lng/lat to world mapping of the map's projection, mercator's by default
     * @param findTileIDs - finds the terrain's tiles in view of a camera, {@link getTerrainTileIDs} by default
     */
    constructor(tileManager: TileManager, options: TerrainSpecification, store: MapStore, getWorldCoordinateHelper: () => WorldCoordinateHelper = () => mercatorWorldCoordinateHelper, findTileIDs: typeof getTerrainTileIDs = getTerrainTileIDs) {
        this._findTileIDs = findTileIDs;
        this._getWorldCoordinateHelper = getWorldCoordinateHelper;
        this._demTileManager = tileManager;
        this._store = store;
        this._demTileStrategy = new TerrainDEMTileStrategy(tileManager.getSource());
        tileManager.addStrategy(this._demTileStrategy);
        this.tileSize = this._demTileStrategy.tileSize;
        this._subscriptions = [tileManager.on('data', (event) => this._onDEMSourceData(event))];
        this.options = options;
        this.exaggeration = typeof options.exaggeration === 'number' ? options.exaggeration : 1.0;
        this._minMaxElevationCache = new Map();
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
        const tileIDs = this._findTileIDs(projectedCamera, this.worldCoordinateHelper, this);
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
     * @deprecated Use {@link TerrainGPUResources.meshSize} of {@link Painter.terrainGPUResources} instead; it will be removed in the next major version.
     */
    get meshSize(): number {
        return this._gpuResources.meshSize;
    }

    set meshSize(meshSize: number) {
        this._gpuResources.meshSize = meshSize;
    }

    /**
     * @deprecated Use {@link TerrainGPUResources.getTerrainData} of {@link Painter.terrainGPUResources} instead; it will be removed in the next major version.
     */
    getTerrainData(tileID: OverscaledTileID): TerrainData {
        return this._gpuResources.getTerrainData(tileID);
    }

    /**
     * @deprecated Use {@link TerrainGPUResources.getMesh} of {@link Painter.terrainGPUResources} instead; it will be removed in the next major version.
     */
    getTerrainMesh(tileId: OverscaledTileID, globeEnabled: boolean): Mesh {
        return this._gpuResources.getMesh(tileId, globeEnabled);
    }

    /**
     * @deprecated Use {@link TerrainGPUResources.getDepthFramebuffer} of {@link Painter.terrainGPUResources} instead; it will be removed in the next major version.
     */
    getFramebuffer(): Framebuffer {
        return this._gpuResources.getDepthFramebuffer();
    }

    /**
     * @deprecated Use {@link TerrainGPUResources.getHeightMapFramebuffer} of {@link Painter.terrainGPUResources} instead; it will be removed in the next major version.
     */
    getHeightMapFramebuffer(texture: WebGLTexture): Framebuffer {
        return this._gpuResources.getHeightMapFramebuffer(texture);
    }

    /**
     * @deprecated Use {@link getTerrainSkirtLength} instead; it will be removed in the next major version.
     */
    getSkirtLength(zoom: number): number {
        return getTerrainSkirtLength(zoom, this.worldCoordinateHelper);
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
        let z = this._demTileStrategy.getSourceZoom(tileID);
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
    private _isWaitingForDEMTile(tileID: OverscaledTileID): boolean {
        const source = this._demTileManager.getSource();
        const z = this._demTileStrategy.getSourceZoom(tileID);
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

        const sampler = this._getElevationSampler(normalized.tileID);
        return sampler ? sampler(normalized.x, normalized.y, extent) : 0;
    }

    /**
     * Get the elevation for given {@link LngLat} in respect of exaggeration.
     * @param lnglat - the location
     * @param zoom - the zoom, use {@link getElevationForLngLat} if you don't want a specific zoom level, but more accurate results.
     * @returns the elevation
     */
    getElevationForLngLatZoom(lnglat: LngLat, zoom: number): number {
        const worldCoordinateHelper = this.worldCoordinateHelper;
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
        return this.getElevationForLngLatZoom(lnglat, getFallbackZoom(tileZoom));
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
        const index = this._getCoverageIndex(ownDemOnly);
        if (!index) return undefined;
        const worldCoordinateHelper = this.worldCoordinateHelper;
        const {x, y} = worldCoordinateHelper.worldFromLngLat(lnglat.lng, lnglat.lat);
        const sample = sampleAt(index, this.exaggeration, x, y, worldCoordinateHelper.wraps);
        return sample.demLoaded ? sample.elevation : undefined;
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
        const worldCoordinateHelper = this.worldCoordinateHelper;
        if (!isInBoundsForZoomLngLat(zoom, worldCoordinateHelper.wraps ? lnglat.wrap() : lnglat, worldCoordinateHelper)) return 'none';
        const {tileID} = this._getOverscaledTileIDFromLngLatZoom(lnglat, zoom);
        if (this.getDEMTile(tileID, true)?.dem) return 'loaded';
        return this._isWaitingForDEMTile(tileID) ? 'loading' : 'none';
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

    /** The cached sampler of a tile's raw DEM elevation, or null when its DEM data is not loaded. */
    private _getElevationSampler(tileID: OverscaledTileID): TerrainElevationSampler | null {
        const key = tileID.key;
        const cachedSampler = this._samplerCache.get(key);
        if (cachedSampler) return cachedSampler;
        const sampler = this._createElevationSampler(tileID);
        if (sampler) this._samplerCache.set(key, sampler);
        return sampler;
    }

    /**
     * A function that samples a tile's raw DEM elevation, without exaggeration, or null when the tile's DEM data is
     * not loaded. The DEM tile is the tile's own or a loaded parent's, so the tile's coordinates are scaled and offset
     * into it, as `TerrainGPUResources` does for the renderer; the sampler places DEM pixels at cell
     * centres, matching `get_elevation` in the vertex shader prelude.
     */
    private _createElevationSampler(tileID: OverscaledTileID): TerrainElevationSampler | null {
        const sourceTile = this.getDEMTile(tileID, true);
        const dem = sourceTile?.dem;
        if (!sourceTile || !dem) return null;

        const dz = tileID.canonical.z - sourceTile.tileID.canonical.z;
        const tilesPerDemTile = 1 << dz;
        // Store the vector-tile to DEM-pixel transform once for the hot sampling loop.
        const demPixelScale = dem.dim / (EXTENT * tilesPerDemTile);
        const demPixelOffsetX = (tileID.canonical.x - (tileID.canonical.x >> dz << dz)) / tilesPerDemTile * dem.dim + DEM_CELL_CENTER_OFFSET;
        const demPixelOffsetY = (tileID.canonical.y - (tileID.canonical.y >> dz << dz)) / tilesPerDemTile * dem.dim + DEM_CELL_CENTER_OFFSET;
        return (x: number, y: number, extent: number): number => {
            const extentScale = extent === EXTENT ? 1 : EXTENT / extent;
            return dem.sampleBilinear(
                x * extentScale * demPixelScale + demPixelOffsetX,
                y * extentScale * demPixelScale + demPixelOffsetY
            );
        };
    }

    /**
     * Clear what the terrain keeps of its DEM data: the CPU samplers, which may retain a previously selected DEM tile,
     * the coverage indexes built from them, and the lowest and highest elevation of each tile. Missing DEM data is never cached, so a later sample can retry.
     * @internal
     */
    resetElevationCache(): void {
        this._samplerCache.clear();
        this._minMaxElevationCache.clear();
        this._coverageIndex = undefined;
        this._ownDemCoverageIndex = undefined;
    }

    /**
     * Index of the tiles the terrain currently renders, for sampling the terrain surface on the CPU.
     * @returns the index, or null when no terrain tile is renderable
     */
    getCoverageIndex(): TerrainCoverageIndex | null {
        return this._getCoverageIndex(false);
    }

    /**
     * @param ownDemOnly - whether a tile whose own DEM data has not loaded has none, though a loaded parent's is drawn
     * in its place
     */
    private _getCoverageIndex(ownDemOnly: boolean): TerrainCoverageIndex | null {
        if (ownDemOnly) {
            if (this._ownDemCoverageIndex === undefined) this._ownDemCoverageIndex = this._buildCoverageIndex(true);
            return this._ownDemCoverageIndex;
        }
        if (this._coverageIndex === undefined) this._coverageIndex = this._buildCoverageIndex(false);
        return this._coverageIndex;
    }

    private _buildCoverageIndex(ownDemOnly: boolean): TerrainCoverageIndex | null {
        const zooms: number[] = [];
        const samplerPerTile = new Map<string, TerrainElevationSampler | null>();
        let minElevation = 0;
        let maxElevation = 0;

        for (const tileID of this._tileIDs) {
            const {canonical, wrap} = tileID;
            if (!zooms.includes(canonical.z)) zooms.push(canonical.z);
            const sampler = ownDemOnly && !this.getDEMTile(tileID)?.dem ? null : this._getElevationSampler(tileID);
            samplerPerTile.set(`${wrap}/${canonical.z}/${canonical.x}/${canonical.y}`, sampler);
            const dem = this.getDEMTile(tileID, true)?.dem;
            minElevation = Math.min(minElevation, (dem?.min ?? 0) * this.exaggeration);
            maxElevation = Math.max(maxElevation, (dem?.max ?? 0) * this.exaggeration);
        }

        if (samplerPerTile.size === 0) return null;
        zooms.sort((a, b) => b - a);
        return {zooms, samplerPerTile, minElevation: minElevation - BRACKET_PADDING_M, maxElevation: maxElevation + BRACKET_PADDING_M};
    }

    /**
     * The lowest elevation, in respect of exaggeration, of the terrain's tile at a location and zoom, 0 where no DEM data
     * has loaded for it.
     */
    getMinTileElevationForLngLatZoom(lnglat: LngLat, zoom: number): number {
        const worldCoordinateHelper = this.worldCoordinateHelper;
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
    get worldCoordinateHelper(): WorldCoordinateHelper {
        return this._getWorldCoordinateHelper();
    }

    _getOverscaledTileIDFromLngLatZoom(lnglat: LngLat, zoom: number): { tileID: OverscaledTileID; worldX: number; worldY: number} {
        const worldCoordinateHelper = this.worldCoordinateHelper;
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

/**
 * The zoom {@link Terrain.getElevationForLngLat} passes to {@link Terrain.getElevationForLngLatZoom} where no drawn
 * tile has DEM data: the camera's tile zoom, where the terrain's tiles are loaded.
 */
function getFallbackZoom(tileZoom: number): number {
    return Math.min(tileZoom, TERRAIN_MAX_ZOOM);
}
