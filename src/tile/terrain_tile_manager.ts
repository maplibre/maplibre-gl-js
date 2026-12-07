import {Tile} from './tile.ts';
import {EXTENT} from '../data/extent.ts';
import {mat4} from 'gl-matrix';
import {Evented} from '../util/evented.ts';
import {now} from '../util/time_control.ts';
import {coveringTiles} from '../geo/projection/covering_tiles.ts';
import {createMat4f64} from '../util/util.ts';

import type {Terrain} from '../render/terrain.ts';
import type {CanonicalTileRange} from '../source/image_source.ts';
import type {Source} from '../source/source.ts';
import type {TileManager} from './tile_manager.ts';
import type {OverscaledTileID} from './tile_id.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';
import type {MapStore} from '../store/map_state.ts';
import type {MapSourceDataEvent} from '../ui/events.ts';
import type {Subscription} from '../util/util.ts';

/**
 * @internal
 * This class is a helper for the Terrain-class, it:
 *
 * - loads raster-dem tiles
 * - manages all renderToTexture tiles.
 * - caches previous rendered tiles.
 * - finds all necessary renderToTexture tiles for a OverscaledTileID area
 * - finds the corresponding raster-dem tile for OverscaledTileID
 */
export class TerrainTileManager extends Evented {
    /**
     * tile manager for the raster-dem source.
     */
    tileManager: TileManager;
    /**
     * stores all render-to-texture tiles.
     */
    _tiles: {[_: string]: Tile};
    /**
     * contains a list of tileID-keys for the current scene. (only for performance)
     */
    _renderableTilesKeys: string[];
    /**
     * For each tile, the key of its raster-dem tile and the source zoom that key was scaled to, which changes once the
     * source has loaded its zoom range.
     */
    _sourceTileCache: {[_: string]: {zoom: number; key: string}};
    /**
     * minimum zoomlevel to render the terrain.
     */
    minzoom: number;
    /**
     * maximum zoomlevel to render the terrain.
     */
    maxzoom: number;
    /**
     * render-to-texture tileSize in scene.
     */
    tileSize: number;
    /**
     * raster-dem tiles will load for performance the actualZoom - deltaZoom zoom-level.
     */
    deltaZoom: number;
    /**
     * used to determine whether the depth framebuffer needs updating
     */
    _lastTilesetChange: number = now();
    /**
     * The map's store, in whose `terrain` field the tile manager keeps the terrain's state, see {@link TerrainState}.
     */
    private readonly _store: MapStore;
    /** The tile manager's subscriptions to the events of its DEM source. */
    private readonly _subscriptions: Subscription[];

    constructor(tileManager: TileManager, store: MapStore) {
        super();
        this.tileManager = tileManager;
        this._store = store;
        this._tiles = {};
        this._renderableTilesKeys = [];
        this._sourceTileCache = {};
        this.minzoom = 0;
        this.maxzoom = 22;
        this.deltaZoom = 1;
        this.tileSize = tileManager._source.tileSize * 2 ** this.deltaZoom;
        tileManager.usedForTerrain = true;
        tileManager.tileSize = this.tileSize;
        this._subscriptions = [tileManager.on('data', (event) => this._onDEMSourceData(event))];
    }

    destruct(): void {
        for (const subscription of this._subscriptions) subscription.unsubscribe();
        this.tileManager.usedForTerrain = false;
        this.tileManager.tileSize = null;
        this.releaseAllRTT();
    }

    getSource(): Source {
        return this.tileManager._source;
    }

    /**
     * Load Terrain Tiles, create internal render-to-texture tiles, free GPU memory.
     * @param projectedCamera - the camera the scene is seen with
     * @param worldCoordinateHelper - the world mapping the camera was projected with
     * @param terrain - the terrain
     * @returns true when the set of renderable tiles changed
     */
    update(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: Terrain): boolean {
        // load raster-dem tiles for the current scene.
        this.tileManager.update(projectedCamera, worldCoordinateHelper, terrain);
        // create internal render-to-texture tiles for the current scene.
        this._renderableTilesKeys = [];
        const keys = {};
        let changed = false;
        for (const tileID of coveringTiles(projectedCamera, worldCoordinateHelper, {
            tileSize: this.tileSize,
            minzoom: this.minzoom,
            maxzoom: this.maxzoom,
            reparseOverscaled: false,
            terrain
        })) {
            keys[tileID.key] = true;
            this._renderableTilesKeys.push(tileID.key);
            if (!this._tiles[tileID.key]) {
                tileID.terrainRttPosMatrix32f = new Float32Array(16);
                mat4.ortho(tileID.terrainRttPosMatrix32f, 0, EXTENT, EXTENT, 0, 0, 1);
                this._tiles[tileID.key] = new Tile(tileID, this.tileSize);
                this._lastTilesetChange = now();
                changed = true;
            }
        }
        // free unused tiles
        for (const key in this._tiles) {
            if (!keys[key]) {
                this._tiles[key].releaseRTT(this.tileManager.map.painter);
                delete this._tiles[key];
                changed = true;
            }
        }
        return changed;
    }

    /**
     * Releases RTT objects whose canonical area overlaps `tileID` in the same world copy.
     * Source and terrain tiles can have different overscaling levels for overlapping areas.
     */
    releaseRTT(tileID: OverscaledTileID): void {
        for (const key in this._tiles) {
            const tile = this._tiles[key];
            if (tile.tileID.wrap !== tileID.wrap) continue;
            const canonical = tile.tileID.canonical;
            if (canonical.equals(tileID.canonical) || canonical.isChildOf(tileID.canonical) || tileID.canonical.isChildOf(canonical))
                tile.releaseRTT(this.tileManager.map.painter);
        }
    }

    /**
     * Release the A RTT objects for all tiles.
     */
    releaseAllRTT(): void {
        for (const key in this._tiles) {
            const tile = this._tiles[key];
            tile.releaseRTT(this.tileManager.map.painter);
        }
    }

    /**
     * Raises the terrain's DEM revision in the map's store when a DEM tile of its source has loaded, see
     * {@link TerrainState.demRevision}.
     */
    private _onDEMSourceData(event: MapSourceDataEvent): void {
        if (event.tile) this._store.setState((state) => ({terrain: {demRevision: state.terrain.demRevision + 1}}));
    }

    /**
     * get a list of tiles, which are loaded and should be rendered in the current scene
     * @returns the renderable tiles
     */
    getRenderableTiles(): Tile[] {
        return this._renderableTilesKeys.map(key => this.getTileByID(key));
    }

    /**
     * get terrain tile by the TileID key
     * @param id - the tile id
     * @returns the tile
     */
    getTileByID(id: string): Tile {
        return this._tiles[id];
    }

    /**
     * Searches for the corresponding current renderable terrain-tiles
     * @param tileID - the tile to look for
     * @returns the tiles that were found
     */
    getTerrainCoords(
        tileID: OverscaledTileID,
        terrainTileRanges?: {[zoom: string]: CanonicalTileRange}
    ): Record<string, OverscaledTileID> {
        if (terrainTileRanges) {
            return this._getTerrainCoordsForTileRanges(tileID, terrainTileRanges);
        } else {
            return this._getTerrainCoordsForRegularTile(tileID);
        }
    }

    /**
     * Searches for the corresponding current renderable terrain-tiles.
     * Includes terrain tiles that are either:
     * - the same as the tileID
     * - a parent of the tileID
     * - a child of the tileID
     * @param tileID - the tile to look for
     * @returns the tiles that were found
     */
    _getTerrainCoordsForRegularTile(tileID: OverscaledTileID): Record<string, OverscaledTileID> {
        const coords: Record<string, OverscaledTileID> = {};
        for (const key of this._renderableTilesKeys) {
            const terrainTileID = this._tiles[key].tileID;
            const isSameTile = terrainTileID.canonical.equals(tileID.canonical);
            const isTerrainTileChild = terrainTileID.canonical.isChildOf(tileID.canonical);
            if (!isSameTile && !isTerrainTileChild && !tileID.canonical.isChildOf(terrainTileID.canonical)) continue;

            const coord = tileID.clone();
            const mat = createMat4f64();
            if (isSameTile) {
                mat4.ortho(mat, 0, EXTENT, EXTENT, 0, 0, 1);
            } else if (isTerrainTileChild) {
                const dz = terrainTileID.canonical.z - tileID.canonical.z;
                const dx = terrainTileID.canonical.x - (terrainTileID.canonical.x >> dz << dz);
                const dy = terrainTileID.canonical.y - (terrainTileID.canonical.y >> dz << dz);
                const size = EXTENT >> dz;
                mat4.ortho(mat, 0, size, size, 0, 0, 1); // Note: we are using `size` instead of `EXTENT` here
                mat4.translate(mat, mat, [-dx * size, -dy * size, 0]);
            } else {
                const dz = tileID.canonical.z - terrainTileID.canonical.z;
                const dx = tileID.canonical.x - (tileID.canonical.x >> dz << dz);
                const dy = tileID.canonical.y - (tileID.canonical.y >> dz << dz);
                const size = EXTENT >> dz;
                mat4.ortho(mat, 0, EXTENT, EXTENT, 0, 0, 1);
                mat4.translate(mat, mat, [dx * size, dy * size, 0]);
                mat4.scale(mat, mat, [1 / (2 ** dz), 1 / (2 ** dz), 0]);
            }
            coord.terrainRttPosMatrix32f = new Float32Array(mat);
            coords[key] = coord;
        }
        return coords;
    }

    /**
     * Searches for the corresponding current renderable terrain-tiles.
     * Includes terrain tiles that are within terrain tile ranges.
     * @param tileID - the tile to look for
     * @returns the tiles that were found
     */
    _getTerrainCoordsForTileRanges(
        tileID: OverscaledTileID,
        terrainTileRanges: {[zoom: string]: CanonicalTileRange}
    ): Record<string, OverscaledTileID> {
        const coords: Record<string, OverscaledTileID> = {};
        for (const key of this._renderableTilesKeys) {
            const terrainTileID = this._tiles[key].tileID;
            if (!this._isWithinTileRanges(terrainTileID, terrainTileRanges)) {
                continue;
            }

            const coord = tileID.clone();
            const mat = createMat4f64();
            if (terrainTileID.canonical.z === tileID.canonical.z) {
                const dx = tileID.canonical.x - terrainTileID.canonical.x
                    + tileID.wrap * (1 << tileID.canonical.z); // include wrap shift
                const dy = tileID.canonical.y - terrainTileID.canonical.y;
                mat4.ortho(mat, 0, EXTENT, EXTENT, 0, 0, 1);
                mat4.translate(mat, mat, [dx * EXTENT, dy * EXTENT, 0]);
            } else if (terrainTileID.canonical.z > tileID.canonical.z) {
                const dz = terrainTileID.canonical.z - tileID.canonical.z;
                // this translation is needed to project tileID to terrainTileID zoom level
                const dx = terrainTileID.canonical.x - (terrainTileID.canonical.x >> dz << dz)
                    + tileID.wrap * (1 << terrainTileID.canonical.z); // include wrap shift
                const dy = terrainTileID.canonical.y - (terrainTileID.canonical.y >> dz << dz);
                // this translation is needed if terrainTileID is not a parent of tileID
                const dx2 = tileID.canonical.x - (terrainTileID.canonical.x >> dz);
                const dy2 = tileID.canonical.y - (terrainTileID.canonical.y >> dz);

                const size = EXTENT >> dz;
                mat4.ortho(mat, 0, size, size, 0, 0, 1);
                mat4.translate(mat, mat, [-dx * size + dx2 * EXTENT, -dy * size + dy2 * EXTENT, 0]);
            } else { // terrainTileID.canonical.z < tileID.canonical.z
                const dz = tileID.canonical.z - terrainTileID.canonical.z;
                // this translation is needed to project tileID to terrainTileID zoom level
                const dx = tileID.canonical.x - (tileID.canonical.x >> dz << dz)
                    + tileID.wrap * (1 << tileID.canonical.z); // include wrap shift
                const dy = tileID.canonical.y - (tileID.canonical.y >> dz << dz);
                // this translation is needed if terrainTileID is not a parent of tileID
                const dx2 = (tileID.canonical.x >> dz) - terrainTileID.canonical.x;
                const dy2 = (tileID.canonical.y >> dz) - terrainTileID.canonical.y;

                const size = EXTENT << dz;
                mat4.ortho(mat, 0, size, size, 0, 0, 1);
                mat4.translate(mat, mat, [dx * EXTENT + dx2 * size, dy * EXTENT + dy2 * size, 0]);
            }
            coord.terrainRttPosMatrix32f = new Float32Array(mat);
            coords[key] = coord;
        }
        return coords;
    }

    /**
     * find the covering raster-dem tile
     * @param tileID - the tile to look for
     * @param searchForDEM - Optional parameter to search for (parent) source tiles with loaded dem.
     * @returns the tile
     */
    getSourceTile(tileID: OverscaledTileID, searchForDEM?: boolean): Tile | undefined {
        const source = this.tileManager._source;
        let z = this._getSourceZoom(tileID, source);
        if (z === undefined) return undefined;
        // cache for tileID to terrain-tileID
        if (this._sourceTileCache[tileID.key]?.zoom !== z) this._sourceTileCache[tileID.key] = {zoom: z, key: tileID.scaledTo(z).key};
        let tile = this.findTileInCaches(this._sourceTileCache[tileID.key].key);
        // during tile-loading phase look if parent tiles (with loaded dem) are available.
        if (!tile?.dem && searchForDEM) {
            while (z >= source.minzoom && !tile?.dem)
                tile = this.findTileInCaches(tileID.scaledTo(z--).key);
        }
        return tile;
    }

    /**
     * Whether the terrain is still waiting for DEM data for a terrain tile that has none: the source tile covering it
     * lies within the source's zoom range and bounds, and has not failed to load.
     * @param tileID - the terrain tile
     * @returns false where the source will not serve DEM data for the tile
     */
    isStillWaitingForDEM(tileID: OverscaledTileID): boolean {
        const source = this.tileManager._source;
        const z = this._getSourceZoom(tileID, source);
        if (z === undefined) return false;
        const sourceTileID = tileID.scaledTo(z);
        if (source.hasTile && !source.hasTile(sourceTileID)) return false;
        return this.findTileInCaches(sourceTileID.key)?.state !== 'errored';
    }

    /**
     * The zoom of the raster-dem tile that covers a terrain tile: `deltaZoom` below the terrain tile, kept within the
     * source's zoom range, so a terrain tile at the source's minzoom uses the source tile at that zoom.
     * @param tileID - the terrain tile
     * @param source - the raster-dem source
     * @returns the zoom, or undefined where the source has no tiles at or below the terrain tile's zoom
     */
    private _getSourceZoom(tileID: OverscaledTileID, source: Source): number | undefined {
        let z = Math.min(tileID.overscaledZ - this.deltaZoom, source.maxzoom);
        if (z < source.minzoom) z = source.minzoom;
        return z <= tileID.overscaledZ ? z : undefined;
    }

    findTileInCaches(key: string): Tile | undefined {
        let tile = this.tileManager.getTileByID(key);
        if (tile) {
            return tile;
        }
        tile = this.tileManager._outOfViewCache.getByKey(key);
        return tile;
    }

    /**
     * gets whether any tiles were loaded after a specific time. This is used to update the depth framebuffer.
     * @param time - the time
     * @returns true if any tiles came into view at or after the specified time
     */
    anyTilesAfterTime(time: number = now()): boolean {
        return this._lastTilesetChange >= time;
    }

    /**
     * Checks whether a tile is within the canonical tile ranges.
     * @param tileID - Tile to check
     * @param canonicalTileRanges - Canonical tile ranges
     * @returns
     */
    private _isWithinTileRanges(
        tileID: OverscaledTileID,
        canonicalTileRanges: {[zoom: string]: CanonicalTileRange}
    ): boolean {
        const range = canonicalTileRanges[tileID.canonical.z];

        return !!range && (
            tileID.wrap > range.minWrap || tileID.wrap < range.maxWrap ||
            tileID.canonical.x >= range.minTileXWrapped &&
            tileID.canonical.x <= range.maxTileXWrapped &&
            tileID.canonical.y >= range.minTileY &&
            tileID.canonical.y <= range.maxTileY
        );
    }
}
