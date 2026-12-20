import {EXTENT} from '../data/extent.ts';

import type {DrawnSurface, TerrainSample} from '../camera/camera_terrain_utils.ts';

export type TerrainElevationSampler = (x: number, y: number, extent: number) => number;

/** Tile coordinates run from 0 up to but not including `EXTENT`; a point on the far edge is clamped back into the tile. */
const MAX_TILE_COORD = EXTENT * (1 - 1e-12);

/** A drawn tile's DEM data, which is a loaded parent's while its own loads. */
export type DrawnSurfaceTile = {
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
    private readonly _tiles: Map<string, DrawnSurfaceTile>;
    /** The zooms of the drawn tiles, highest first. */
    private readonly _zooms: number[];
    private readonly _exaggeration: number;

    /**
     * @param tiles - the drawn tiles' DEM data by `wrap/z/x/y`
     * @param zooms - the zooms of the drawn tiles
     * @param minElevation - an elevation the whole surface lies above, exaggeration included
     * @param maxElevation - an elevation the whole surface lies below, exaggeration included
     * @param exaggeration - what the samplers' elevations are multiplied by
     */
    constructor(tiles: Map<string, DrawnSurfaceTile>, zooms: Iterable<number>, minElevation: number, maxElevation: number, exaggeration: number) {
        this._tiles = tiles;
        this._zooms = [...zooms].sort((a, b) => b - a);
        this.minElevation = minElevation;
        this.maxElevation = maxElevation;
        this._exaggeration = exaggeration;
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
            const tile = this._tiles.get(`${wrap}/${z}/${tileX}/${tileY}`);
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
