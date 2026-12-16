import {EXTENT} from '../data/extent.ts';

import type {DrawnSurface, TerrainSample} from '../camera/camera_terrain.ts';

export type TerrainElevationSampler = (x: number, y: number, extent: number) => number;

/** Tile coordinates run from 0 up to but not including `EXTENT`; a point on the far edge is clamped back into the tile. */
const MAX_TILE_COORD = EXTENT * (1 - 1e-12);

const NOT_COVERED: TerrainSample = {covered: false, demLoaded: false, elevation: 0};

/**
 * @internal
 * The drawn terrain tiles' elevation samplers, indexed by world copy and tile, as the surface they draw together.
 */
export class TerrainCoverage implements DrawnSurface {
    readonly minElevation: number;
    readonly maxElevation: number;
    private readonly _samplerPerTile: Map<string, TerrainElevationSampler | null>;
    /** The zooms of the drawn tiles, highest first. */
    private readonly _zooms: number[];
    private readonly _exaggeration: number;

    /**
     * @param samplerPerTile - the sampler of each drawn tile's raw elevation, null while its DEM data loads, by `wrap/z/x/y`
     * @param zooms - the zooms of the drawn tiles
     * @param minElevation - an elevation the whole surface lies above, exaggeration included
     * @param maxElevation - an elevation the whole surface lies below, exaggeration included
     * @param exaggeration - what the samplers' elevations are multiplied by
     */
    constructor(samplerPerTile: Map<string, TerrainElevationSampler | null>, zooms: Iterable<number>, minElevation: number, maxElevation: number, exaggeration: number) {
        this._samplerPerTile = samplerPerTile;
        this._zooms = [...zooms].sort((a, b) => b - a);
        this.minElevation = minElevation;
        this.maxElevation = maxElevation;
        this._exaggeration = exaggeration;
    }

    /** See {@link DrawnSurface.sampleAt}. */
    sampleAt(worldX: number, worldY: number, wraps: boolean): TerrainSample {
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
            const key = `${wrap}/${z}/${tileX}/${tileY}`;
            if (!this._samplerPerTile.has(key)) continue;
            const sampler = this._samplerPerTile.get(key);
            if (!sampler) return {covered: true, demLoaded: false, elevation: 0};
            const x = Math.min((scaledX - tileX) * EXTENT, MAX_TILE_COORD);
            const y = Math.min((scaledY - tileY) * EXTENT, MAX_TILE_COORD);
            return {covered: true, demLoaded: true, elevation: sampler(x, y, EXTENT) * this._exaggeration};
        }
        return NOT_COVERED;
    }
}
