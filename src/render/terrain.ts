import {mat4} from 'gl-matrix';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {Tile} from '../tile/tile.ts';
import {RGBAImage} from '../util/image.ts';
import {Pos3dArray, TriangleIndexArray} from '../data/array_types.g.ts';
import pos3dAttributes from '../data/pos3d_attributes.ts';
import {SegmentVector} from '../data/segment.ts';
import {Texture} from '../webgl/texture.ts';
import {getTerrainSourceZoom, getTerrainTileSize} from '../tile/tile_strategy.ts';
import {coveringTiles} from '../geo/projection/covering_tiles.ts';
import {now} from '../util/time_control.ts';
import {EXTENT} from '../data/extent.ts';
import {Mesh} from './mesh.ts';
import {isInBoundsForZoomLngLat} from '../util/world_bounds.ts';
import {NORTH_POLE_Y, SOUTH_POLE_Y} from './subdivision.ts';
import {TerrainCoverage, type TerrainCoverageIndex} from './terrain_coverage.ts';
import {mercatorWorldCoordinateHelper} from '../geo/mercator_coordinate.ts';

import type {LngLat} from '../geo/lng_lat.ts';
import type {Framebuffer} from '../webgl/framebuffer.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {TerrainSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {Painter} from './painter.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {MapStore} from '../store/map_state.ts';
import type {MapSourceDataEvent} from '../ui/events.ts';
import type {Subscription} from '../util/util.ts';

/**
 * @experimental
 * A float texture for {@link CustomRenderMethodInput.renderTerrainHeightMap}, such as `RGBA32F`, which needs the
 * `EXT_color_buffer_float` extension to be drawn into. Red holds the elevation in meters, including the terrain exaggeration, alpha
 * is 1 where terrain is loaded and 0 elsewhere, and the first row is the south edge.
 */
export type TerrainHeightMapTarget = {
    /** A texture in the map's WebGL context. */
    texture: WebGLTexture;
    /** The width of the texture in pixels. */
    width: number;
    /** The height of the texture in pixels. */
    height: number;
    /** The area to draw, `[minX, minY, maxX, maxY]` in {@link MercatorCoordinate} units, with x counting world copies. */
    bounds: [number, number, number, number];
};

/**
 * @internal
 * A terrain GPU related object
 */
export type TerrainData = {
    'u_depth': number;
    'u_terrain': number;
    'u_terrain_dim': number;
    'u_terrain_matrix': mat4;
    'u_terrain_unpack': number[];
    'u_terrain_exaggeration': number;
    texture: WebGLTexture;
    depthTexture: WebGLTexture;
    tile: Tile;
};

/**
 * @internal
 * Where the DEM data under a location stands, see {@link Terrain.getElevationAndDEMStateForLngLat}:
 * - `loaded`: it has loaded.
 * - `loading`: none has loaded yet, but it can still arrive.
 * - `none`: none has loaded and none will: the location is outside the source's bounds or zoom range, or its tile
 * failed to load.
 */
export type DEMState = 'loaded' | 'loading' | 'none';

/** The lowest and highest elevation in a tile, including the terrain's exaggeration, or null where no DEM data has loaded for it. */
type MinMaxElevation = {
    minElevation: number | null;
    maxElevation: number | null;
};

/**
 * @internal
 * This is the main class which handles most of the 3D Terrain logic. It has the following topics:
 *
 * 1. reads raster-dem tiles from the tile manager of the raster-dem source
 * 2. creates a depth-framebuffer, which is used to calculate the visibility of coordinates
 * 3. stores all render-to-texture tiles in the this._tiles
 * 4. calculates the elevation for a specific tile-coordinate
 * 5. creates a terrain-mesh
 *
 * A note about the GPU resource-usage:
 *
 * Framebuffers:
 *
 * - one for the depth framebuffer with the size of the map-div.
 * - one for rendering a tile to texture with the size of tileSize (= 512x512).
 *
 * Textures:
 *
 * - one texture for an empty raster-dem tile with size 1x1
 * - one texture for an empty depth-buffer, when terrain is disabled with size 1x1
 * - one texture for an each loaded raster-dem with size of the source.tileSize
 * - one texture for the depth-framebuffer with the size of the map-div.
 * - finally for each render-to-texture tile (= this._tiles) a set of textures
 * for each render stack (The stack-concept is documented in painter.ts).
 *
 * Normally there exists 1-3 Textures per tile, depending on the stylesheet.
 * Each Textures has the size 2*tileSize (= 1024x1024). Also there exists a
 * cache of the last 150 newest rendered tiles.
 *
 */
export class Terrain {
    /**
     * The style this terrain corresponds to
     */
    painter: Painter;
    /**
     * stores all render-to-texture tiles.
     */
    _tiles: Record<string, Tile>;
    /**
     * contains a list of tileID-keys for the current scene. (only for performance)
     */
    _renderableTilesKeys: string[];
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
     * used to determine whether the depth framebuffer needs updating
     */
    _lastTilesetChange: number = now();
    /**
     * the TerrainSpecification object passed to this instance
     */
    readonly options: TerrainSpecification;
    /**
     * define the meshSize per tile.
     */
    meshSize: number;
    /**
     * multiplicator for the elevation. Used to make terrain more "extreme".
     */
    readonly exaggeration: number;
    /**
     * to not see pixels in the render-to-texture tiles it is good to render them bigger
     * this number is the multiplicator (must be a power of 2) for the current tileSize.
     * So to get good results with not too much memory footprint a value of 2 should be fine.
     */
    qualityFactor: number;
    /**
     * holds the framebuffer object in size of the screen to render the depth into a texture.
     */
    _fbo: Framebuffer;
    _heightMapFbo: Framebuffer;
    _fboDepthTexture: Texture;
    _emptyDepthTexture: Texture;
    /**
     * GL Objects for the terrain-mesh
     * The mesh is a regular mesh, which has the advantage that it can be reused for all tiles.
     */
    _meshCache: { [key: string]: Mesh } = {};
    /**
     * variables for an empty dem texture, which is used while the raster-dem tile is loading.
     */
    _emptyDemUnpack: number[];
    _emptyDemTexture: Texture;
    _emptyDemMatrix: mat4;
    /**
     * as of overzooming of raster-dem tiles in high zoomlevels, this cache contains
     * matrices to transform from vector-tile coords to raster-dem-tile coords.
     */
    _demMatrixCache: Map<string, mat4>;
    /** The lowest and highest elevation of each tile asked for since the DEM data last changed, by tile key. */
    _minMaxElevationCache: Map<string, MinMaxElevation>;
    /**
     * For each of the terrain's tiles, the raster-dem tile that covers it and the source zoom it was scaled to, which
     * changes once the source has loaded its zoom range.
     */
    _demTileIDs: Record<string, {zoom: number; tileID: OverscaledTileID}> = {};
    /** The drawn tiles' DEM data as sampled on the CPU, see {@link TerrainCoverage}. */
    coverage: TerrainCoverage;
    /**
     * Controls how terrain skirt length is calculated.
     * @see {@link MapOptions.terrainSkirtLength}
     */
    _terrainSkirtLength: 'none' | 'auto';
    /** Reads the lng/lat to world mapping of the map's projection, which the map can switch while the terrain is on. */
    private readonly _getWorldCoordinateHelper: () => WorldCoordinateHelper;
    /** The tile manager of the terrain's raster-dem source. */
    private readonly _demTileManager: TileManager;
    /** The map's store, in whose `terrain` field the terrain keeps its state, see {@link TerrainState}. */
    private readonly _store: MapStore;
    /** The terrain's subscriptions to the events of its DEM source. */
    private readonly _subscriptions: Subscription[];
    /**
     * @param store - the map's store, in which the terrain keeps its state
     * @param getWorldCoordinateHelper - reads the lng/lat to world mapping of the map's projection, mercator's by default
     */
    constructor(painter: Painter, tileManager: TileManager, options: TerrainSpecification, store: MapStore, terrainSkirtLength: 'none' | 'auto' = 'auto', getWorldCoordinateHelper: () => WorldCoordinateHelper = () => mercatorWorldCoordinateHelper) {
        this.painter = painter;
        this._getWorldCoordinateHelper = getWorldCoordinateHelper;
        this._demTileManager = tileManager;
        this._store = store;
        this._tiles = {};
        this._renderableTilesKeys = [];
        this.minzoom = 0;
        this.maxzoom = 22;
        this.tileSize = getTerrainTileSize(tileManager.getSource());
        this._subscriptions = [tileManager.on('data', (event) => this._onDEMSourceData(event))];
        this.options = options;
        this.exaggeration = typeof options.exaggeration === 'number' ? options.exaggeration : 1.0;
        this._terrainSkirtLength = terrainSkirtLength;
        this.qualityFactor = 2;
        this.meshSize = 128;
        this._demMatrixCache = new Map();
        this._minMaxElevationCache = new Map();
        this.coverage = new TerrainCoverage((tileID, searchForDEM) => this.getDEMTile(tileID, searchForDEM), this.exaggeration, () => this._worldCoordinateHelper);
    }

    destroy(): void {
        if (this._fbo) {
            this._fbo.destroy();
            this._fbo = null;
        }
        if (this._heightMapFbo) {
            this._heightMapFbo.destroy();
            this._heightMapFbo = null;
        }
        if (this._fboDepthTexture) {
            this._fboDepthTexture.destroy();
            this._fboDepthTexture = null;
        }
        if (this._emptyDemTexture) {
            this._emptyDemTexture.destroy();
            this._emptyDemTexture = null;
        }
        if (this._emptyDepthTexture) {
            this._emptyDepthTexture.destroy();
            this._emptyDepthTexture = null;
        }
        for (const key in this._meshCache) {
            this._meshCache[key].destroy();
        }
        this._meshCache = {};
        for (const subscription of this._subscriptions) subscription.unsubscribe();
        this.releaseAllRTT();
    }

    /**
     * Create internal render-to-texture tiles, free GPU memory.
     * @param projectedCamera - the camera the scene is seen with
     * @param worldCoordinateHelper - the world mapping the camera was projected with
     */
    update(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper): void {
        this._renderableTilesKeys = [];
        const keys = {};
        let changed = false;
        for (const tileID of coveringTiles(projectedCamera, worldCoordinateHelper, {
            tileSize: this.tileSize,
            minzoom: this.minzoom,
            maxzoom: this.maxzoom,
            reparseOverscaled: false,
            terrain: this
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
                this._tiles[key].releaseRTT(this.painter);
                delete this._tiles[key];
                changed = true;
            }
        }
        if (!changed) return;

        // The cached samplers and coverage index are only valid for the tile set they were built from.
        this.coverage.setTileIDs(this.getRenderableTiles().map((tile) => tile.tileID));
        this.resetElevationCache();
    }

    /**
     * get a list of tiles, which are loaded and should be rendered in the current scene
     * @returns the renderable tiles
     */
    getRenderableTiles(): Tile[] {
        return this._renderableTilesKeys.map(key => this._tiles[key]);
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
     * Release the RTT objects for `tileID` (and its ancestors/descendants),
     */
    releaseRTT(tileID: OverscaledTileID): void {
        for (const key in this._tiles) {
            const tile = this._tiles[key];
            if (tile.tileID.equals(tileID) || tile.tileID.isChildOf(tileID) || tileID.isChildOf(tile.tileID))
                tile.releaseRTT(this.painter);
        }
    }

    /**
     * Release the A RTT objects for all tiles.
     */
    releaseAllRTT(): void {
        for (const key in this._tiles) {
            const tile = this._tiles[key];
            tile.releaseRTT(this.painter);
        }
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
        let z = getTerrainSourceZoom(source, tileID);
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
    isWaitingForDEMTile(tileID: OverscaledTileID): boolean {
        const source = this._demTileManager.getSource();
        const z = getTerrainSourceZoom(source, tileID);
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

        const sampler = this.coverage.getSampler(normalized.tileID);
        return sampler ? sampler(normalized.x, normalized.y, extent) : 0;
    }

    /**
     * Get the elevation for given {@link LngLat} in respect of exaggeration.
     * @param lnglat - the location
     * @param zoom - the zoom, use {@link getElevationForLngLat} if you don't want a specific zoom level, but more accurate results.
     * @returns the elevation
     */
    getElevationForLngLatZoom(lnglat: LngLat, zoom: number): number {
        const worldCoordinateHelper = this._worldCoordinateHelper;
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
        return this.getElevationForLngLatZoom(lnglat, this._getFallbackZoom(tileZoom));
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
        return this.coverage.sample(lnglat, ownDemOnly);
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
        const zoom = this._getFallbackZoom(tileZoom);
        const worldCoordinateHelper = this._worldCoordinateHelper;
        if (!isInBoundsForZoomLngLat(zoom, worldCoordinateHelper.wraps ? lnglat.wrap() : lnglat, worldCoordinateHelper)) return {elevation, demState: 'none'};
        const {tileID} = this._getOverscaledTileIDFromLngLatZoom(lnglat, zoom);
        if (this.getDEMTile(tileID, true)?.dem) return {elevation, demState: 'loaded'};
        return {elevation, demState: this.isWaitingForDEMTile(tileID) ? 'loading' : 'none'};
    }

    /**
     * The zoom {@link getElevationForLngLat} passes to {@link getElevationForLngLatZoom} where no drawn tile has DEM
     * data: the camera's tile zoom, where the terrain's tiles are loaded.
     */
    private _getFallbackZoom(tileZoom: number): number {
        return Math.min(tileZoom, this.maxzoom);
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

    /**
     * Clear what the terrain keeps of its DEM data: the CPU samplers of the drawn tiles, which may retain a previously
     * selected DEM tile, and the lowest and highest elevation of each tile.
     * @internal
     */
    resetElevationCache(): void {
        this.coverage.reset();
        this._minMaxElevationCache.clear();
    }

    /**
     * Index of the tiles the terrain currently renders, for sampling the terrain surface on the CPU.
     * @returns the index, or null when no terrain tile is renderable
     */
    getCoverageIndex(): TerrainCoverageIndex | null {
        return this.coverage.getIndex();
    }

    /**
     * Get the matrix that maps a tile's coordinates into the DEM tile it is rendered with.
     * The transform is derived from the loaded DEM tile's own zoom level, not from the source's
     * declared maxzoom: {@link Terrain.getDEMTile} falls back to a loaded parent tile while the deepest DEM
     * tile is still loading, and the scale and offset must match the tile that is actually used.
     * @param tileID - the tile id
     * @param sourceTile - the DEM tile that is used for this tile, either its own tile or a loaded parent
     * @returns the matrix that maps the tile's coordinates onto the DEM tile
     */
    _getDEMTileMatrix(tileID: OverscaledTileID, sourceTile: Tile): mat4 {
        const matrixKey = `${sourceTile.tileID.key}/${tileID.key}`;
        const cachedMatrix = this._demMatrixCache.get(matrixKey);
        if (cachedMatrix) return cachedMatrix;

        const dz = tileID.canonical.z - sourceTile.tileID.canonical.z;
        const dx = tileID.canonical.x - (tileID.canonical.x >> dz << dz);
        const dy = tileID.canonical.y - (tileID.canonical.y >> dz << dz);
        const demMatrix = mat4.fromScaling(new Float64Array(16), [1 / (EXTENT << dz), 1 / (EXTENT << dz), 0]);
        mat4.translate(demMatrix, demMatrix, [dx * EXTENT, dy * EXTENT, 0]);
        this._demMatrixCache.set(matrixKey, demMatrix);
        return demMatrix;
    }

    /**
     * returns a Terrain Object for a tile. Unless the tile corresponds to data (e.g. tile is loading), return a flat dem object
     * @param tileID - the tile to get the terrain for
     * @returns the terrain data to use in the program
     */
    getTerrainData(tileID: OverscaledTileID): TerrainData {
        // create empty DEM Objects, which will used while raster-dem tiles are loading.
        // creates an empty depth-buffer texture which is needed, during the initialization process of the 3d mesh..
        if (!this._emptyDemTexture) {
            const context = this.painter.context;
            const image = new RGBAImage({width: 1, height: 1}, new Uint8Array(1 * 4));
            this._emptyDepthTexture = new Texture(context, image, context.gl.RGBA, {premultiply: false});
            this._emptyDemUnpack = [0, 0, 0, 0];
            this._emptyDemTexture = new Texture(context, new RGBAImage({width: 1, height: 1}), context.gl.RGBA, {premultiply: false});
            this._emptyDemTexture.bind(context.gl.NEAREST, context.gl.CLAMP_TO_EDGE);
            this._emptyDemMatrix = mat4.identity([]);
        }
        // find covering dem tile and prepare demTexture
        const sourceTile = this.getDEMTile(tileID, true);
        if (sourceTile?.dem && (!sourceTile.demTexture || sourceTile.needsTerrainPrepare)) {
            const context = this.painter.context;
            sourceTile.demTexture ||= this.painter.getTileTexture(sourceTile.dem.stride);
            if (sourceTile.demTexture) sourceTile.demTexture.update(sourceTile.dem.getPixels(), {premultiply: false});
            else sourceTile.demTexture = new Texture(context, sourceTile.dem.getPixels(), context.gl.RGBA, {premultiply: false});
            sourceTile.demTexture.bind(context.gl.NEAREST, context.gl.CLAMP_TO_EDGE);
            sourceTile.needsTerrainPrepare = false;
        }
        const terrainMatrix = sourceTile ? this._getDEMTileMatrix(tileID, sourceTile) : this._emptyDemMatrix;
        // return uniform values & textures
        return {
            'u_depth': 2,
            'u_terrain': 3,
            'u_terrain_dim': sourceTile?.dem?.dim || 1,
            'u_terrain_matrix': terrainMatrix,
            'u_terrain_unpack': sourceTile?.dem?.getUnpackVector() || this._emptyDemUnpack,
            'u_terrain_exaggeration': this.exaggeration,
            texture: (sourceTile?.demTexture || this._emptyDemTexture).texture,
            depthTexture: (this._fboDepthTexture || this._emptyDepthTexture).texture,
            tile: sourceTile
        };
    }

    /**
     * get a framebuffer as big as the map-div, which will be used to render depth into a texture
     * @returns the frame buffer
     */
    getFramebuffer(): Framebuffer {
        const painter = this.painter;
        const width = painter.width / devicePixelRatio;
        const height = painter.height / devicePixelRatio;
        if (this._fbo && (this._fbo.width !== width || this._fbo.height !== height)) {
            this._fbo.destroy();
            this._fboDepthTexture.destroy();
            delete this._fbo;
            delete this._fboDepthTexture;
        }
        if (!this._fboDepthTexture) {
            this._fboDepthTexture = new Texture(painter.context, {width, height, data: null}, painter.context.gl.RGBA, {premultiply: false});
            this._fboDepthTexture.bind(painter.context.gl.NEAREST, painter.context.gl.CLAMP_TO_EDGE);
        }
        if (!this._fbo) {
            this._fbo = painter.context.createFramebuffer(width, height, true, false);
            this._fbo.depthAttachment.set(painter.context.createRenderbuffer(painter.context.gl.DEPTH_COMPONENT16, width, height));
        }
        this._fbo.colorAttachment.set(this._fboDepthTexture.texture);
        return this._fbo;
    }

    /**
     * get the framebuffer that draws the height map into a texture of a custom layer
     * @param texture - the texture to draw into
     * @returns the frame buffer
     */
    getHeightMapFramebuffer(texture: WebGLTexture): Framebuffer {
        this._heightMapFbo ||= this.painter.context.createFramebuffer(1, 1, false, false);
        this._heightMapFbo.colorAttachment.set(texture);
        return this._heightMapFbo;
    }

    /**
     * create a regular mesh which will be used by all terrain-tiles
     * @param globeEnabled - whether the globe is rendering, which adds the pole geometry of the edge tiles
     * @returns the created regular mesh
     */
    getTerrainMesh(tileId: OverscaledTileID, globeEnabled: boolean): Mesh {
        const northPole = globeEnabled && tileId.canonical.y === 0;
        const southPole = globeEnabled && tileId.canonical.y === (1 << tileId.canonical.z) - 1;
        const key = `m_${northPole ? 'n' : ''}_${southPole ? 's' : ''}`;
        if (this._meshCache[key]) {
            return this._meshCache[key];
        }
        const context = this.painter.context;

        const vertexArray = new Pos3dArray();
        const indexArray = new TriangleIndexArray();
        const meshSize = this.meshSize;
        const delta = EXTENT / meshSize;
        const meshSize2 = meshSize * meshSize;
        for (let y = 0; y <= meshSize; y++) for (let x = 0; x <= meshSize; x++) {
            vertexArray.emplaceBack(x * delta, y * delta, 0);
        }
        for (let y = 0; y < meshSize2; y += meshSize + 1) for (let x = 0; x < meshSize; x++) {
            indexArray.emplaceBack(x + y, meshSize + x + y + 1, meshSize + x + y + 2);
            indexArray.emplaceBack(x + y, meshSize + x + y + 2, x + y + 1);
        }
        if (this._terrainSkirtLength !== 'none') {
            this._buildSkirts(vertexArray, indexArray, meshSize, delta, northPole, southPole);
        }

        const mesh = new Mesh(
            context.createVertexBuffer(vertexArray, pos3dAttributes.members),
            context.createIndexBuffer(indexArray),
            SegmentVector.simpleSegment(0, 0, vertexArray.length, indexArray.length)
        );
        this._meshCache[key] = mesh;
        return mesh;
    }

    /**
     * Calculates the height of the tile skirts for the "auto" strategy: a fifth of the tile width in meters, taking
     * the meters per world unit at the center of the world square (the equator for mercator, where one world unit
     * is the earth's circumference).
     * @see {@link MapOptions.terrainSkirtLength}
     * @param zoom - current zoomlevel
     * @returns the elevation delta in meters
     */
    getSkirtLength(zoom: number): number {
        // divide by 5 is evaluated by trial & error to get a frame in the right height
        return this._worldCoordinateHelper.metersPerWorldUnit(0.5, 0.5) / Math.pow(2, Math.max(zoom, 0)) / 5;
    }

    getMinTileElevationForLngLatZoom(lnglat: LngLat, zoom: number): number {
        const worldCoordinateHelper = this._worldCoordinateHelper;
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
    private get _worldCoordinateHelper(): WorldCoordinateHelper {
        return this._getWorldCoordinateHelper();
    }

    _getOverscaledTileIDFromLngLatZoom(lnglat: LngLat, zoom: number): { tileID: OverscaledTileID; worldX: number; worldY: number} {
        const worldCoordinateHelper = this._worldCoordinateHelper;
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

    /** Add an extra frame around the mesh to avoid hairline gaps (stitching) on tile boundaries with different zoomlevels.
     * @see {@link MapOptions.terrainSkirtLength}
    */
    _buildSkirts(vertexArray: Pos3dArray, indexArray: TriangleIndexArray, meshSize: number, delta: number, northPole: boolean, southPole: boolean): void {
        const offsetTop = vertexArray.length;
        const offsetTopEdge = 0;
        const offsetBottom = offsetTop + (meshSize + 1);
        const offsetBottomEdge = (meshSize + 1) * meshSize;
        const northY = northPole ? NORTH_POLE_Y : 0;
        const northZ = northPole ? 0 : 1;
        const southY = southPole ? SOUTH_POLE_Y : EXTENT;
        const southZ = southPole ? 0 : 1;
        for (let x = 0; x <= meshSize; x++) {
            vertexArray.emplaceBack(x * delta, northY, northZ);
        }
        for (let x = 0; x <= meshSize; x++) {
            vertexArray.emplaceBack(x * delta, southY, southZ);
        }
        for (let x = 0; x < meshSize; x++) {
            indexArray.emplaceBack(offsetBottomEdge + x, offsetBottom + x, offsetBottom + x + 1);
            indexArray.emplaceBack(offsetBottomEdge + x, offsetBottom + x + 1, offsetBottomEdge + x + 1);
            indexArray.emplaceBack(offsetTopEdge + x, offsetTop + x + 1, offsetTop + x);
            indexArray.emplaceBack(offsetTopEdge + x, offsetTopEdge + x + 1, offsetTop + x + 1);
        }
        // left-right frame
        const offsetLeft = vertexArray.length;
        const offsetRight = offsetLeft + (meshSize + 1) * 2;
        for (const x of [0, 1]) for (let y = 0; y <= meshSize; y++) for (const z of [0, 1]) {
            vertexArray.emplaceBack(x * EXTENT, y * delta, z);
        }
        for (let y = 0; y < meshSize * 2; y += 2) {
            indexArray.emplaceBack(offsetLeft + y, offsetLeft + y + 1, offsetLeft + y + 3);
            indexArray.emplaceBack(offsetLeft + y, offsetLeft + y + 3, offsetLeft + y + 2);
            indexArray.emplaceBack(offsetRight + y, offsetRight + y + 3, offsetRight + y + 1);
            indexArray.emplaceBack(offsetRight + y, offsetRight + y + 2, offsetRight + y + 3);
        }
    }
}
