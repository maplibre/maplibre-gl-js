import {mercatorWorldCoordinateHelper} from '../geo/mercator_coordinate.ts';
import {getTerrainTileIDs, TERRAIN_MAX_ZOOM} from './terrain_tiles.ts';
import {sampleAt, type TerrainCoverageIndex, type TerrainElevationSampler} from './terrain_coverage.ts';

import type {OverscaledTileID} from '../tile/tile_id.ts';
import type {LngLat} from '../geo/lng_lat.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';
import type {DEMState, Terrain} from './terrain.ts';

/** Keeps the elevation bracket non-degenerate when the terrain is entirely flat, such as unloaded DEMs. */
const BRACKET_PADDING_M = 10;

/**
 * @internal
 * The terrain as drawn: the elevation of its tiles in view with the DEM data they are drawn with, for the camera, the
 * markers and whatever else has to agree with the terrain on the screen.
 */
export class DrawnTerrain {
    /** The terrain whose tiles are drawn. */
    readonly terrain: Terrain;
    /** The terrain's tiles in view as of the last {@link update}, which are drawn. */
    private _tileIDs: OverscaledTileID[] = [];
    private _tileKeys: Set<string> = new Set();
    /**
     * The drawn tiles' DEM data as sampled on the CPU: an index of their elevation samplers, built on first use and
     * kept until the tiles change or the terrain resets its elevation cache, in two views: every drawn tile's DEM
     * data, a loaded parent's where the tile's own has not loaded, or only the tiles' own. undefined means not built
     * yet; null that no tile is drawn.
     */
    private _coverageIndex: TerrainCoverageIndex | null | undefined;
    private _ownDemCoverageIndex: TerrainCoverageIndex | null | undefined;
    /** The {@link Terrain.elevationCacheRevision} both indexes were built at. */
    private _elevationCacheRevision: number;
    /** Reads the lng/lat to world mapping of the map's projection, which the map can switch while the terrain is on. */
    private readonly _getWorldCoordinateHelper: () => WorldCoordinateHelper;
    private readonly _findTileIDs: typeof getTerrainTileIDs;

    /**
     * @param terrain - the terrain whose tiles are drawn
     * @param getWorldCoordinateHelper - reads the lng/lat to world mapping of the map's projection, mercator's by default
     * @param findTileIDs - finds the terrain's tiles in view of a camera, {@link getTerrainTileIDs} by default
     */
    constructor(terrain: Terrain, getWorldCoordinateHelper: () => WorldCoordinateHelper = () => mercatorWorldCoordinateHelper, findTileIDs: typeof getTerrainTileIDs = getTerrainTileIDs) {
        this.terrain = terrain;
        this._elevationCacheRevision = terrain.elevationCacheRevision;
        this._getWorldCoordinateHelper = getWorldCoordinateHelper;
        this._findTileIDs = findTileIDs;
    }

    /** The terrain's exaggeration, which every elevation includes. */
    get exaggeration(): number {
        return this.terrain.exaggeration;
    }

    /** See {@link Terrain.getMinTileElevationForLngLatZoom}. */
    getMinTileElevationForLngLatZoom(lnglat: LngLat, zoom: number): number {
        return this.terrain.getMinTileElevationForLngLatZoom(lnglat, zoom);
    }

    /**
     * Finds the terrain's tiles in view of a camera, which are drawn. A change of tiles resets the terrain's elevation
     * cache, which is only valid for the tiles it was built from, see {@link Terrain.resetElevationCache}.
     * @returns the tiles, nearest to the camera first
     */
    update(projectedCamera: ProjectedCamera): OverscaledTileID[] {
        const tileIDs = this._findTileIDs(projectedCamera, this._getWorldCoordinateHelper(), this.terrain);
        const keys = new Set<string>();
        let changed = false;
        for (const tileID of tileIDs) {
            keys.add(tileID.key);
            changed ||= !this._tileKeys.has(tileID.key);
        }
        changed ||= keys.size !== this._tileKeys.size;
        this._tileKeys = keys;
        this._tileIDs = tileIDs;
        if (changed) this.terrain.resetElevationCache();
        return tileIDs;
    }

    /**
     * Index of the tiles the terrain currently renders, for sampling the terrain surface on the CPU.
     * @returns the index, or null when no terrain tile is renderable
     */
    getCoverageIndex(): TerrainCoverageIndex | null {
        return this._getCoverageIndex(false);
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
        return this.terrain.getElevationForLngLatZoom(lnglat, getFallbackZoom(tileZoom));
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
        const worldCoordinateHelper = this._getWorldCoordinateHelper();
        const {x, y} = worldCoordinateHelper.worldFromLngLat(lnglat.lng, lnglat.lat);
        const sample = sampleAt(index, this.terrain.exaggeration, x, y, worldCoordinateHelper.wraps);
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
        return {elevation, demState: this.terrain.getDEMStateForLngLatZoom(lnglat, getFallbackZoom(tileZoom))};
    }

    /**
     * @param ownDemOnly - whether a tile whose own DEM data has not loaded has none, though a loaded parent's is drawn
     * in its place
     */
    private _getCoverageIndex(ownDemOnly: boolean): TerrainCoverageIndex | null {
        if (this._elevationCacheRevision !== this.terrain.elevationCacheRevision) {
            this._elevationCacheRevision = this.terrain.elevationCacheRevision;
            this._coverageIndex = undefined;
            this._ownDemCoverageIndex = undefined;
        }
        if (ownDemOnly) {
            if (this._ownDemCoverageIndex === undefined) this._ownDemCoverageIndex = this._buildCoverageIndex(true);
            return this._ownDemCoverageIndex;
        }
        if (this._coverageIndex === undefined) this._coverageIndex = this._buildCoverageIndex(false);
        return this._coverageIndex;
    }

    private _buildCoverageIndex(ownDemOnly: boolean): TerrainCoverageIndex | null {
        const terrain = this.terrain;
        const zooms: number[] = [];
        const samplerPerTile = new Map<string, TerrainElevationSampler | null>();
        let minElevation = 0;
        let maxElevation = 0;

        for (const tileID of this._tileIDs) {
            const {canonical, wrap} = tileID;
            if (!zooms.includes(canonical.z)) zooms.push(canonical.z);
            const sampler = ownDemOnly && !terrain.getDEMTile(tileID)?.dem ? null : terrain.getElevationSampler(tileID);
            samplerPerTile.set(`${wrap}/${canonical.z}/${canonical.x}/${canonical.y}`, sampler);
            const dem = terrain.getDEMTile(tileID, true)?.dem;
            minElevation = Math.min(minElevation, (dem?.min ?? 0) * terrain.exaggeration);
            maxElevation = Math.max(maxElevation, (dem?.max ?? 0) * terrain.exaggeration);
        }

        if (samplerPerTile.size === 0) return null;
        zooms.sort((a, b) => b - a);
        return {zooms, samplerPerTile, minElevation: minElevation - BRACKET_PADDING_M, maxElevation: maxElevation + BRACKET_PADDING_M};
    }
}

/**
 * The zoom {@link DrawnTerrain.getElevationForLngLat} passes to {@link Terrain.getElevationForLngLatZoom} where no
 * drawn tile has DEM data: the camera's tile zoom, where the terrain's tiles are loaded.
 */
function getFallbackZoom(tileZoom: number): number {
    return Math.min(tileZoom, TERRAIN_MAX_ZOOM);
}
