import {EXTENT} from '../data/extent.ts';

import type {OverscaledTileID} from '../tile/tile_id.ts';
import type {LngLat} from '../geo/lng_lat.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';
import type {Terrain} from './terrain.ts';

export type TerrainElevationSampler = (x: number, y: number, extent: number) => number;

const MAX_BISECTIONS = 40;
const HIT_EPSILON_M = 1e-6;
/**
 * @internal
 * The last fraction of the camera-to-location distance within which a terrain hit does not count for
 * `isLocationOccluded` in `camera_math.ts`, so the terrain the location sits on never hides it.
 */
export const TERRAIN_OCCLUSION_MARGIN = 0.01;
/** Keeps the elevation bracket non-degenerate when the terrain is entirely flat, such as unloaded DEMs. */
const BRACKET_PADDING_M = 10;
/** Tile coordinates run from 0 up to but not including `EXTENT`; a point on the far edge is clamped back into the tile. */
const MAX_TILE_COORD = EXTENT * (1 - 1e-12);

export type TerrainSample = {
    covered: boolean;
    /** Whether the elevation comes from loaded DEM data rather than the flat surface rendered while it loads. */
    demLoaded: boolean;
    elevation: number;
};

export type TerrainCoverageIndex = {
    zooms: number[];
    samplerPerTile: Map<string, TerrainElevationSampler | null>;
    minElevation: number;
    maxElevation: number;
};

const NOT_COVERED: TerrainSample = {covered: false, demLoaded: false, elevation: 0};

/**
 * The elevation of the terrain as drawn: its tiles in view and the DEM data they are drawn with, as sampled on the
 * CPU. That is an index of the tiles' elevation samplers, built on first use and kept until {@link reset}, in two
 * views: every drawn tile's DEM data, a loaded parent's where the tile's own has not loaded, or only the tiles' own.
 */
export class TerrainCoverage {
    /** The terrain's tiles in view, which are drawn. */
    private _tileIDs: OverscaledTileID[] = [];
    private _tileKeys: Set<string> = new Set();
    /** undefined means not built yet; null that no terrain tile is drawn. */
    private _index: TerrainCoverageIndex | null | undefined;
    private _ownDemIndex: TerrainCoverageIndex | null | undefined;
    /** The terrain whose elevation the drawn tiles are sampled from. */
    private readonly _terrain: Terrain;
    /** Reads the lng/lat to world mapping of the map's projection, which the map can switch while the terrain is on. */
    private readonly _getWorldCoordinateHelper: () => WorldCoordinateHelper;

    constructor(terrain: Terrain, getWorldCoordinateHelper: () => WorldCoordinateHelper) {
        this._terrain = terrain;
        this._getWorldCoordinateHelper = getWorldCoordinateHelper;
    }

    /**
     * Sets the terrain's tiles in view, which are drawn, and drops both indexes when the tiles have changed.
     * @returns whether the tiles have changed, which leaves the terrain's elevation cache stale, see
     * {@link Terrain.resetElevationCache}
     */
    setTileIDs(tileIDs: OverscaledTileID[]): boolean {
        const keys = new Set<string>();
        let changed = false;
        for (const tileID of tileIDs) {
            keys.add(tileID.key);
            changed ||= !this._tileKeys.has(tileID.key);
        }
        changed ||= keys.size !== this._tileKeys.size;
        this._tileKeys = keys;
        if (!changed) return false;

        this._tileIDs = tileIDs;
        this.reset();
        return true;
    }

    /** Drops both indexes, which may retain a previously selected DEM tile. */
    reset(): void {
        this._index = undefined;
        this._ownDemIndex = undefined;
    }

    /**
     * Index of the tiles the terrain currently renders, for sampling the terrain surface on the CPU.
     * @returns the index, or null when no terrain tile is renderable
     */
    getIndex(): TerrainCoverageIndex | null {
        return this._getIndex(false);
    }

    /**
     * @param ownDemOnly - whether a tile whose own DEM data has not loaded has none, though a loaded parent's is drawn
     * in its place
     */
    private _getIndex(ownDemOnly: boolean): TerrainCoverageIndex | null {
        if (ownDemOnly) {
            if (this._ownDemIndex === undefined) this._ownDemIndex = this._build(true);
            return this._ownDemIndex;
        }
        if (this._index === undefined) this._index = this._build(false);
        return this._index;
    }

    /**
     * Get the elevation of the terrain as drawn at the given {@link LngLat}, in respect of exaggeration, where a drawn
     * tile has DEM data there: its own, or with `ownDemOnly` false a loaded parent's drawn in its place, which can be
     * a few hundred meters off until the tile's own loads.
     * @param lnglat - the location
     * @param ownDemOnly - whether only a drawn tile's own DEM data counts
     * @returns the elevation, or undefined where no drawn tile has that DEM data
     */
    sample(lnglat: LngLat, ownDemOnly: boolean = false): number | undefined {
        const index = this._getIndex(ownDemOnly);
        if (!index) return undefined;
        const worldCoordinateHelper = this._getWorldCoordinateHelper();
        const {x, y} = worldCoordinateHelper.worldFromLngLat(lnglat.lng, lnglat.lat);
        const sample = sampleAt(index, this._terrain.exaggeration, x, y, worldCoordinateHelper.wraps);
        return sample.demLoaded ? sample.elevation : undefined;
    }

    private _build(ownDemOnly: boolean): TerrainCoverageIndex | null {
        const terrain = this._terrain;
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
 * Elevation of the rendered terrain surface at a world position, and whether it is covered at all.
 * A covered tile whose DEM has not loaded yet is flat at zero, which is what the terrain mesh renders.
 * @param wraps - whether x wraps into world copies (mercator); a planar CRS has no terrain outside its world square
 */
export function sampleAt(index: TerrainCoverageIndex, exaggeration: number, worldX: number, worldY: number, wraps: boolean): TerrainSample {
    if (worldY < 0 || worldY >= 1) return NOT_COVERED;
    if (!wraps && (worldX < 0 || worldX >= 1)) return NOT_COVERED;
    const wrap = wraps ? Math.floor(worldX) : 0;
    const wrappedX = worldX - wrap;

    for (const z of index.zooms) {
        const scale = 1 << z;
        const scaledX = wrappedX * scale;
        const scaledY = worldY * scale;
        const tileX = Math.floor(scaledX);
        const tileY = Math.floor(scaledY);
        const key = `${wrap}/${z}/${tileX}/${tileY}`;
        if (!index.samplerPerTile.has(key)) continue;
        const sampler = index.samplerPerTile.get(key);
        if (!sampler) return {covered: true, demLoaded: false, elevation: 0};
        const x = Math.min((scaledX - tileX) * EXTENT, MAX_TILE_COORD);
        const y = Math.min((scaledY - tileY) * EXTENT, MAX_TILE_COORD);
        return {covered: true, demLoaded: true, elevation: sampler(x, y, EXTENT) * exaggeration};
    }
    return NOT_COVERED;
}

/**
 * Whether a height in meters is at or below the sampled terrain surface.
 * The epsilon absorbs rounding when a bracket endpoint lands exactly on the surface.
 */
export function isBelowTerrainSample(sample: TerrainSample, height: number): boolean {
    return sample.covered && height <= sample.elevation + HIT_EPSILON_M;
}

/**
 * Narrows the bracket `[lo, hi]` around the surface crossing until it is shorter than `tolerance` in ray parameter units.
 */
export function bisect<Ray>(ray: Ray, isBelowTerrain: (ray: Ray, t: number) => boolean, lo: number, hi: number, tolerance: number): {lo: number; hi: number} {
    for (let j = 0; j < MAX_BISECTIONS && hi - lo > tolerance; j++) {
        const mid = (lo + hi) / 2;
        if (isBelowTerrain(ray, mid)) hi = mid;
        else lo = mid;
    }
    return {lo, hi};
}
