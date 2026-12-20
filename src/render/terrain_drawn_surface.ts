import {EXTENT} from '../data/extent.ts';

import type {DrawnSurface, TerrainSample} from '../camera/camera_terrain_utils.ts';
import type {ElevationProvider, TerrainElevationSampler} from '../tile/elevation_provider.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';

/** Tile coordinates run from 0 up to but not including `EXTENT`; a point on the far edge is clamped back into the tile. */
const MAX_TILE_COORD = EXTENT * (1 - 1e-12);

/** Keeps the elevation bracket non-degenerate when the terrain is entirely flat, such as unloaded DEMs. */
const BRACKET_PADDING_M = 10;

/** A drawn tile's DEM data, which is a loaded parent's while its own loads. */
type DrawnSurfaceTile = {
    /** The sampler of the tile's raw elevation, null while no DEM data has loaded for it. */
    sampler: TerrainElevationSampler | null;
    /** Whether the DEM data is the tile's own. */
    ownDem: boolean;
};

type DrawnSurfaceSample = TerrainSample & {
    /** Whether the elevation comes from the drawn tile's own DEM data rather than a loaded parent's. */
    ownDem: boolean;
};

const NOT_COVERED: DrawnSurfaceSample = {covered: false, demLoaded: false, ownDem: false, elevation: 0};

/**
 * @internal
 * The drawn terrain tiles' DEM data, indexed by world copy and tile, as the surface they draw together.
 */
export class TerrainDrawnSurface implements DrawnSurface {
    readonly minElevation: number;
    readonly maxElevation: number;
    /** The drawn tiles' DEM data, see {@link getTileKey}. */
    private readonly _tiles: Map<string, DrawnSurfaceTile> = new Map();
    /** The zooms of the drawn tiles, highest first. */
    private readonly _zooms: number[];
    /** What the samplers' elevations are multiplied by. */
    private readonly _exaggeration: number;

    /**
     * @param tileIDs - the drawn tiles
     * @param elevationProvider - reads the DEM data of the tiles
     */
    constructor(tileIDs: OverscaledTileID[], elevationProvider: ElevationProvider) {
        const zooms = new Set<number>();
        let minElevation = 0;
        let maxElevation = 0;

        for (const tileID of tileIDs) {
            const {canonical, wrap} = tileID;
            zooms.add(canonical.z);
            this._tiles.set(getTileKey(wrap, canonical.z, canonical.x, canonical.y), {
                sampler: elevationProvider.getElevationSampler(tileID),
                ownDem: !!elevationProvider.getDEMTile(tileID)?.dem
            });
            const minMax = elevationProvider.getMinMaxElevation(tileID);
            minElevation = Math.min(minElevation, minMax.minElevation ?? 0);
            maxElevation = Math.max(maxElevation, minMax.maxElevation ?? 0);
        }

        this._zooms = [...zooms].sort((a, b) => b - a);
        this.minElevation = minElevation - BRACKET_PADDING_M;
        this.maxElevation = maxElevation + BRACKET_PADDING_M;
        this._exaggeration = elevationProvider.exaggeration;
    }

    /** See {@link DrawnSurface.sampleAt}. */
    sampleAt(worldX: number, worldY: number, wraps: boolean): DrawnSurfaceSample {
        if (worldY < 0 || worldY >= 1) return NOT_COVERED;
        if (!wraps && (worldX < 0 || worldX >= 1)) return NOT_COVERED;
        const wrap = wraps ? Math.floor(worldX) : 0;
        const wrappedX = worldX - wrap;

        for (const z of this._zooms) {
            const scale = 1 << z;
            const scaledX = wrappedX * scale;
            const scaledY = worldY * scale;
            const tileX = Math.floor(scaledX);
            const tileY = Math.floor(scaledY);
            const tile = this._tiles.get(getTileKey(wrap, z, tileX, tileY));
            if (!tile) continue;
            const {sampler, ownDem} = tile;
            if (!sampler) return {covered: true, demLoaded: false, ownDem, elevation: 0};
            const x = Math.min((scaledX - tileX) * EXTENT, MAX_TILE_COORD);
            const y = Math.min((scaledY - tileY) * EXTENT, MAX_TILE_COORD);
            return {covered: true, demLoaded: true, ownDem, elevation: sampler(x, y, EXTENT) * this._exaggeration};
        }
        return NOT_COVERED;
    }
}

/** What a drawn tile's DEM data is kept by: its world copy, zoom and position. */
function getTileKey(wrap: number, z: number, x: number, y: number): string {
    return `${wrap}/${z}/${x}/${y}`;
}
