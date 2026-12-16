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
     * The elevation at a location: of the surface as drawn where its DEM data has loaded, else of the first loaded
     * tile that covers the location, or 0.
     * @param tileZoom - the camera's tile zoom
     */
    getElevationForLngLat(lnglat: LngLat, tileZoom: number): number;
    /** {@link getElevationForLngLat} together with where the DEM data it reads stands, which tells a missing elevation apart from 0 m. */
    getElevationAndDEMStateForLngLat(lnglat: LngLat, tileZoom: number): {elevation: number; demState: DEMState};
    /**
     * The elevation of the surface as drawn at a location, or undefined where it has no DEM data there.
     * @param ownDemOnly - whether DEM data of a parent tile, drawn until the tile's own loads, does not count
     */
    getDrawnElevationForLngLat(lnglat: LngLat, ownDemOnly?: boolean): number | undefined;
    /** The lowest elevation of the terrain's tile at a location and zoom, 0 where no DEM data has loaded for it. */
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
