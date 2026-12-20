import {mat4} from 'gl-matrix';
import {RGBAImage} from '../util/image.ts';
import {Pos3dArray, TriangleIndexArray} from '../data/array_types.g.ts';
import pos3dAttributes from '../data/pos3d_attributes.ts';
import {SegmentVector} from '../data/segment.ts';
import {EXTENT} from '../data/extent.ts';
import {Mesh} from '../render/mesh.ts';
import {NORTH_POLE_Y, SOUTH_POLE_Y} from '../render/subdivision.ts';
import {subscribeToSlice, type MapStore} from '../store/map_state.ts';

import type {OverscaledTileID} from '../tile/tile_id.ts';
import type {Tile} from '../tile/tile.ts';
import type {Framebuffer} from './framebuffer.ts';
import type {Texture} from './texture.ts';
import type {Painter} from '../render/painter.ts';
import type {ElevationProvider} from '../tile/elevation_provider.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';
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
 * Calculates the height of the tile skirts for the "auto" strategy: a fifth of the tile width in meters, taking
 * the meters per world unit at the center of the world square (the equator for mercator, where one world unit
 * is the earth's circumference).
 * @see {@link MapOptions.terrainSkirtLength}
 * @param zoom - current zoomlevel
 * @param worldCoordinateHelper - the lng/lat to world mapping of the map's projection
 * @returns the elevation delta in meters
 */
export function getTerrainSkirtLength(zoom: number, worldCoordinateHelper: WorldCoordinateHelper): number {
    // divide by 5 is evaluated by trial & error to get a frame in the right height
    return worldCoordinateHelper.metersPerWorldUnit(0.5, 0.5) / Math.pow(2, Math.max(zoom, 0)) / 5;
}

/**
 * @internal
 * What the terrain is drawn with: the mesh of a terrain tile, the DEM textures and uniforms of the tiles drawn on
 * it, and the framebuffer its depth is drawn into.
 *
 * A note about the GPU resource-usage:
 *
 * Framebuffers:
 *
 * - one for the depth framebuffer with the size of the map-div.
 *
 * Textures:
 *
 * - one texture for an empty raster-dem tile with size 1x1
 * - one texture with size 1x1 in place of the depth framebuffer's, until that is first drawn
 * - one texture for an each loaded raster-dem with size of the source.tileSize
 * - one texture for the depth-framebuffer with the size of the map-div.
 */
export class TerrainGPUResources {
    private _painter: Painter;
    private _elevationProvider: ElevationProvider;
    /**
     * define the meshSize per tile.
     */
    meshSize: number = 128;
    /**
     * holds the framebuffer object in size of the screen to render the depth into a texture.
     */
    private _fbo: Framebuffer;
    private _heightMapFbo: Framebuffer;
    private _fboDepthTexture: Texture;
    private _emptyDepthTexture: Texture;
    /**
     * GL Objects for the terrain-mesh
     * The mesh is a regular mesh, which has the advantage that it can be reused for all tiles.
     */
    private _meshCache: { [key: string]: Mesh } = {};
    /**
     * variables for an empty dem texture, which is used while the raster-dem tile is loading.
     */
    private _emptyDemUnpack: number[];
    private _emptyDemTexture: Texture;
    private _emptyDemMatrix: mat4;
    /**
     * as of overzooming of raster-dem tiles in high zoomlevels, this cache contains
     * matrices to transform from vector-tile coords to raster-dem-tile coords.
     */
    private _demMatrixCache: Map<string, mat4> = new Map();
    /**
     * Controls how terrain skirt length is calculated.
     * @see {@link MapOptions.terrainSkirtLength}
     */
    private _skirtLength: 'none' | 'auto';
    private _depthDirty: boolean = true;
    /** The camera matrix and the keys of the terrain tiles the depth framebuffer was last drawn with. */
    private _depthMatrix: mat4 = mat4.identity(new Float64Array(16));
    private _depthTileKeys: string[] = [];
    private readonly _subscriptions: Subscription[];

    /**
     * @param elevationProvider - gives the DEM tiles and the exaggeration of the terrain to draw
     * @param store - the map's store, whose terrain DEM revision marks the depth dirty, see {@link markDepthDirty}
     */
    constructor(painter: Painter, elevationProvider: ElevationProvider, store: MapStore, skirtLength: 'none' | 'auto' = 'auto') {
        this._painter = painter;
        this._elevationProvider = elevationProvider;
        this._skirtLength = skirtLength;
        this._subscriptions = [
            subscribeToSlice(store, (state) => state.terrain.demRevision, () => this.markDepthDirty())
        ];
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
    }

    /**
     * Invalidates cached terrain depth so the next eligible depth pass redraws it.
     * DEM data can change the rendered surface while the camera and terrain tile set stay unchanged.
     * Repeated calls coalesce without rendering or scheduling a frame.
     */
    markDepthDirty(): void {
        this._depthDirty = true;
    }

    /**
     * Takes a camera and the terrain tiles in view as the ones the depth framebuffer is drawn with.
     * @param matrix - the camera's model view projection matrix
     * @param tileIDs - the terrain tiles in view
     * @returns whether the depth framebuffer has to be drawn again: after {@link markDepthDirty}, a camera movement,
     * or a change of the terrain tiles in view
     */
    updateDepthView(matrix: mat4, tileIDs: OverscaledTileID[]): boolean {
        let needsDraw = this._depthDirty;
        needsDraw ||= !mat4.equals(this._depthMatrix, matrix);
        needsDraw ||= tileIDs.length !== this._depthTileKeys.length || tileIDs.some((tileID, i) => tileID.key !== this._depthTileKeys[i]);
        if (!needsDraw) return false;

        mat4.copy(this._depthMatrix, matrix);
        this._depthTileKeys = tileIDs.map((tileID) => tileID.key);
        this._depthDirty = false;
        return true;
    }

    /**
     * Get the matrix that maps a tile's coordinates into the DEM tile it is rendered with.
     * The transform is derived from the loaded DEM tile's own zoom level, not from the source's
     * declared maxzoom: {@link ElevationProvider.getDEMTileOrParent} falls back to a loaded parent tile while the
     * deepest DEM tile is still loading, and the scale and offset must match the tile that is actually used.
     * @param tileID - the tile id
     * @param sourceTile - the DEM tile that is used for this tile, either its own tile or a loaded parent
     * @returns the matrix that maps the tile's coordinates onto the DEM tile
     */
    private _getDEMTileMatrix(tileID: OverscaledTileID, sourceTile: Tile): mat4 {
        const matrixKey = `${sourceTile.tileID.key}/${tileID.key}`;
        const cachedMatrix = this._demMatrixCache.get(matrixKey);
        if (cachedMatrix) return cachedMatrix;

        const dz = tileID.canonical.z - sourceTile.tileID.canonical.z;
        const offset = tileID.canonical.getOffsetInAncestor(dz);
        const demMatrix = mat4.fromScaling(new Float64Array(16), [1 / (EXTENT << dz), 1 / (EXTENT << dz), 0]);
        mat4.translate(demMatrix, demMatrix, [offset.x * EXTENT, offset.y * EXTENT, 0]);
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
            const context = this._painter.context;
            const image = new RGBAImage({width: 1, height: 1}, new Uint8Array(1 * 4));
            this._emptyDepthTexture = context.createTexture(image, 'rgba', {premultiply: false});
            this._emptyDemUnpack = [0, 0, 0, 0];
            this._emptyDemTexture = context.createTexture(new RGBAImage({width: 1, height: 1}), 'rgba', {premultiply: false});
            this._emptyDemTexture.bind('nearest', 'clamp-to-edge');
            this._emptyDemMatrix = mat4.identity([]);
        }
        // find covering dem tile and prepare demTexture
        const sourceTile = this._elevationProvider.getDEMTileOrParent(tileID);
        if (sourceTile?.dem && (!sourceTile.demTexture || sourceTile.needsTerrainPrepare)) {
            const context = this._painter.context;
            sourceTile.demTexture ||= this._painter.getTileTexture(sourceTile.dem.stride);
            if (sourceTile.demTexture) sourceTile.demTexture.update(sourceTile.dem.getPixels(), {premultiply: false});
            else sourceTile.demTexture = context.createTexture(sourceTile.dem.getPixels(), 'rgba', {premultiply: false});
            sourceTile.demTexture.bind('nearest', 'clamp-to-edge');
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
            'u_terrain_exaggeration': this._elevationProvider.exaggeration,
            texture: (sourceTile?.demTexture || this._emptyDemTexture).texture,
            depthTexture: (this._fboDepthTexture || this._emptyDepthTexture).texture,
            tile: sourceTile
        };
    }

    /**
     * get a framebuffer as big as the map-div, which will be used to render depth into a texture
     * @returns the frame buffer
     */
    getDepthFramebuffer(): Framebuffer {
        const painter = this._painter;
        const width = painter.width / devicePixelRatio;
        const height = painter.height / devicePixelRatio;
        if (this._fbo && (this._fbo.width !== width || this._fbo.height !== height)) {
            this._fbo.destroy();
            this._fboDepthTexture.destroy();
            delete this._fbo;
            delete this._fboDepthTexture;
        }
        if (!this._fboDepthTexture) {
            this._fboDepthTexture = painter.context.createTexture({width, height, data: null}, 'rgba', {premultiply: false});
            this._fboDepthTexture.bind('nearest', 'clamp-to-edge');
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
        this._heightMapFbo ||= this._painter.context.createFramebuffer(1, 1, false, false);
        this._heightMapFbo.colorAttachment.set(texture);
        return this._heightMapFbo;
    }

    /**
     * create a regular mesh which will be used by all terrain-tiles
     * @param globeEnabled - whether the globe is rendering, which adds the pole geometry of the edge tiles
     * @returns the created regular mesh
     */
    getMesh(tileId: OverscaledTileID, globeEnabled: boolean): Mesh {
        const northPole = globeEnabled && tileId.canonical.y === 0;
        const southPole = globeEnabled && tileId.canonical.y === (1 << tileId.canonical.z) - 1;
        const key = `m_${northPole ? 'n' : ''}_${southPole ? 's' : ''}`;
        if (this._meshCache[key]) {
            return this._meshCache[key];
        }
        const context = this._painter.context;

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
        if (this._skirtLength !== 'none') {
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

    /** Add an extra frame around the mesh to avoid hairline gaps (stitching) on tile boundaries with different zoomlevels.
     * @see {@link MapOptions.terrainSkirtLength}
    */
    private _buildSkirts(vertexArray: Pos3dArray, indexArray: TriangleIndexArray, meshSize: number, delta: number, northPole: boolean, southPole: boolean): void {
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
