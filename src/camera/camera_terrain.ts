import type {LngLat} from '../geo/lng_lat.ts';

/**
 * @internal
 * Where the DEM data under a location stands, see {@link CameraTerrain.getElevationAndDEMStateForLngLat}:
 * - `loaded`: it has loaded.
 * - `loading`: none has loaded yet, but it can still arrive.
 * - `none`: none has loaded and none will: the location is outside the source's bounds or zoom range, or its tile
 * failed to load.
 */
export type DEMState = 'loaded' | 'loading' | 'none';

/** @internal What the terrain draws at a world position. */
export type TerrainSample = {
    covered: boolean;
    /** Whether the elevation comes from loaded DEM data rather than the flat surface rendered while it loads. */
    demLoaded: boolean;
    elevation: number;
};

/**
 * @internal
 * The surface of the terrain as drawn, in respect of exaggeration, for a ray or a point of the camera to be checked
 * against.
 */
export interface DrawnSurface {
    /** An elevation the whole surface lies above, in meters. */
    readonly minElevation: number;
    /** An elevation the whole surface lies below, in meters. */
    readonly maxElevation: number;
    /**
     * Elevation of the surface at a world position, and whether it is covered at all. A covered tile whose DEM has not
     * loaded yet is flat at zero, which is what the terrain mesh renders.
     * @param wraps - whether x wraps into world copies (mercator); a planar CRS has no terrain outside its world square
     */
    sampleAt(worldX: number, worldY: number, wraps: boolean): TerrainSample;
}

/**
 * @internal
 * What the camera reads of the terrain it is drawn over. The camera depends on this alone, and `Terrain` provides it.
 */
export interface CameraTerrain {
    /**
     * The elevation at a location, in respect of exaggeration. Where a drawn tile with loaded DEM data covers the
     * location this samples the surface as drawn, so the result agrees with the screen; elsewhere it goes up the zoom
     * levels to the first tile with data. Where no DEM data has loaded it gives 0, which
     * {@link getElevationAndDEMStateForLngLat} tells apart from 0 m.
     * @param tileZoom - the camera's tile zoom, at which the terrain's tiles are loaded
     */
    getElevationForLngLat(lnglat: LngLat, tileZoom: number): number;
    /**
     * {@link getElevationForLngLat} together with where the DEM data it reads stands. DEM data has loaded where a drawn
     * tile or the tile it falls back to has it, its own or a loaded parent's, and any elevation other than 0 comes from
     * loaded DEM data.
     */
    getElevationAndDEMStateForLngLat(lnglat: LngLat, tileZoom: number): {elevation: number; demState: DEMState};
    /**
     * The elevation of the terrain as drawn at a location, in respect of exaggeration, or undefined where no drawn tile
     * has DEM data there: its own, or a loaded parent's drawn in its place, which can be a few hundred meters off until
     * the tile's own loads.
     * @param ownDemOnly - whether only a drawn tile's own DEM data counts, false by default
     */
    getDrawnElevationForLngLat(lnglat: LngLat, ownDemOnly?: boolean): number | undefined;
    /** The lowest elevation of the terrain's tile at a location and zoom, in respect of exaggeration, 0 where no DEM data has loaded for it. */
    getMinTileElevationForLngLatZoom(lnglat: LngLat, zoom: number): number;
    /** The surface as drawn, or null when no terrain tile is drawn. It is a snapshot: read it again on the next frame. */
    getDrawnSurface(): DrawnSurface | null;
}

/**
 * @internal
 * The last fraction of the camera-to-location distance within which a terrain hit does not count for
 * `isLocationOccluded` in `camera_math.ts`, so the terrain the location sits on never hides it.
 */
export const TERRAIN_OCCLUSION_MARGIN = 0.01;

const MAX_BISECTIONS = 40;
const HIT_EPSILON_M = 1e-6;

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
