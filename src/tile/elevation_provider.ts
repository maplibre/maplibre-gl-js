import {TERRAIN_DELTA_ZOOM} from './tile_strategy.ts';
import {EXTENT} from '../data/extent.ts';

import type {MinMaxElevation, MinMaxElevationProvider} from '../geo/projection/covering_tiles.ts';
import type {OverscaledTileID} from './tile_id.ts';
import type {Tile} from './tile.ts';
import type {TileManager} from './tile_manager.ts';

/** Samples a tile's raw DEM elevation, without exaggeration, at a coordinate of the tile in units of `extent`. */
export type TerrainElevationSampler = (x: number, y: number, extent: number) => number;

/**
 * Offset, in DEM pixels, from a tile coordinate scaled by `dim` to the pixel index `DEMData.sampleBilinear` expects.
 * DEM pixel `i` describes the cell centred at tile coordinate `(i + 0.5) / dim`, the same placement hillshade and
 * color-relief use, so a sample between two cell centres interpolates the pixels on either side of it.
 */
const DEM_CELL_CENTER_OFFSET = -0.5;

/**
 * @internal
 * Reads the elevation of the terrain's tiles from the raster-dem tiles its source has loaded. It knows nothing of which
 * tiles are in view or drawn, so what picks those can read the elevation from it.
 */
export class ElevationProvider implements MinMaxElevationProvider {
    /** The factor the elevation of the DEM data is multiplied by, from the terrain's options. */
    readonly exaggeration: number;
    /** The tile manager of the raster-dem source. */
    private readonly _tileManager: TileManager;
    /** The lowest and highest elevation of each tile asked for since the DEM data last changed, by tile key. */
    private readonly _minMaxElevationCache: Map<string, MinMaxElevation> = new Map();
    /**
     * For each of the terrain's tiles, the raster-dem tile that covers it and the source zoom it was scaled to, which
     * changes once the source has loaded its zoom range.
     */
    private _demTileIDs: Record<string, {zoom: number; tileID: OverscaledTileID}> = {};
    /** The elevation samplers of the tiles asked for since the DEM data last changed, by tile key. */
    private readonly _samplerCache: Map<string, TerrainElevationSampler> = new Map();

    constructor(tileManager: TileManager, exaggeration: number) {
        this._tileManager = tileManager;
        this.exaggeration = exaggeration;
    }

    /**
     * Clears what is kept of the DEM data: the samplers, which may retain a previously selected DEM tile, and the lowest
     * and highest elevation of each tile.
     */
    reset(): void {
        this._samplerCache.clear();
        this._minMaxElevationCache.clear();
        this._demTileIDs = {};
    }

    /**
     * Finds the raster-dem tile that covers one of the terrain's tiles, in view or in the out of view cache.
     * @param tileID - the terrain tile
     * @returns the tile
     */
    getDEMTile(tileID: OverscaledTileID): Tile | undefined {
        const z = this._getSourceZoom(tileID);
        if (z === undefined) return undefined;
        if (this._demTileIDs[tileID.key]?.zoom !== z) this._demTileIDs[tileID.key] = {zoom: z, tileID: tileID.scaledTo(z)};
        return this._tileManager.findTile(this._demTileIDs[tileID.key].tileID);
    }

    /**
     * Finds the raster-dem tile that covers one of the terrain's tiles, see {@link getDEMTile}, or while that tile has
     * no DEM data, as when it is loading, the nearest of its parents that has.
     * @param tileID - the terrain tile
     * @returns the tile, which has no DEM data where neither it nor a parent of it has loaded
     */
    getDEMTileOrParent(tileID: OverscaledTileID): Tile | undefined {
        let z = this._getSourceZoom(tileID);
        if (z === undefined) return undefined;
        const {minzoom} = this._tileManager.getSource();
        let tile = this.getDEMTile(tileID);
        while (z >= minzoom && !tile?.dem) tile = this._tileManager.findTile(tileID.scaledTo(z--));
        return tile;
    }

    /**
     * Whether DEM data can still arrive for one of the terrain's tiles that has none: the raster-dem tile covering it
     * lies within the source's zoom range and bounds, and has not failed to load.
     * @param tileID - the terrain tile
     * @returns false where the source will not serve DEM data for the tile
     */
    isWaitingForDEMTile(tileID: OverscaledTileID): boolean {
        const source = this._tileManager.getSource();
        const z = this._getSourceZoom(tileID);
        if (z === undefined) return false;
        const sourceTileID = tileID.scaledTo(z);
        if (source.hasTile && !source.hasTile(sourceTileID)) return false;
        return this._tileManager.findTile(sourceTileID)?.state !== 'errored';
    }

    /**
     * The zoom of the raster-dem tile that covers a terrain tile: `TERRAIN_DELTA_ZOOM` below the terrain tile, kept
     * within the source's zoom range, so a terrain tile at the source's minzoom uses the source tile at that zoom.
     * @param tileID - the terrain tile
     * @returns the zoom, or undefined where the source has no tiles at or below the terrain tile's zoom
     */
    private _getSourceZoom(tileID: OverscaledTileID): number | undefined {
        const source = this._tileManager.getSource();
        let z = Math.min(tileID.overscaledZ - TERRAIN_DELTA_ZOOM, source.maxzoom);
        if (z < source.minzoom) z = source.minzoom;
        return z <= tileID.overscaledZ ? z : undefined;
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

        const sampler = this.getElevationSampler(normalized.tileID);
        return sampler ? sampler(normalized.x, normalized.y, extent) : 0;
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
    getElevationSampler(tileID: OverscaledTileID): TerrainElevationSampler | null {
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
        const sourceTile = this.getDEMTileOrParent(tileID);
        const dem = sourceTile?.dem;
        if (!sourceTile || !dem) return null;

        const dz = tileID.canonical.z - sourceTile.tileID.canonical.z;
        const tilesPerDemTile = 1 << dz;
        // Store the vector-tile to DEM-pixel transform once for the hot sampling loop.
        const demPixelScale = dem.dim / (EXTENT * tilesPerDemTile);
        const offset = tileID.canonical.getOffsetInAncestor(dz);
        const demPixelOffsetX = offset.x / tilesPerDemTile * dem.dim + DEM_CELL_CENTER_OFFSET;
        const demPixelOffsetY = offset.y / tilesPerDemTile * dem.dim + DEM_CELL_CENTER_OFFSET;
        return (x: number, y: number, extent: number): number => {
            const extentScale = extent === EXTENT ? 1 : EXTENT / extent;
            return dem.sampleBilinear(
                x * extentScale * demPixelScale + demPixelOffsetX,
                y * extentScale * demPixelScale + demPixelOffsetY
            );
        };
    }

    /** See {@link MinMaxElevationProvider.getMinMaxElevation}. The elevations are kept until {@link reset}. */
    getMinMaxElevation(tileID: OverscaledTileID): MinMaxElevation {
        let minMax = this._minMaxElevationCache.get(tileID.key);
        if (minMax) return minMax;

        const tile = this.getDEMTileOrParent(tileID);
        minMax = {minElevation: null, maxElevation: null};
        if (tile?.dem) {
            minMax.minElevation = tile.dem.min * this.exaggeration;
            minMax.maxElevation = tile.dem.max * this.exaggeration;
        }
        this._minMaxElevationCache.set(tileID.key, minMax);
        return minMax;
    }
}
