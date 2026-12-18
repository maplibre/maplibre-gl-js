import {Color} from '@maplibre/maplibre-gl-style-spec';
import {drawTerrain} from './draw/draw_terrain.ts';
import {drawFillExtrusionGroundOcclusionToTexture} from './draw/draw_fill_extrusion.ts';
import {setFrameUniformWorldSize} from './frame_uniform_buffer.ts';
import {ImageSource} from '../source/image_source.ts';
import {RTT_DIFFERENCES, RTTFingerprint, type RenderStack, type RTTDifference} from './rtt_fingerprint.ts';
import {isCustomStyleLayer} from '../style/style_layer/custom_style_layer.ts';
import {isFillExtrusionStyleLayer, type FillExtrusionStyleLayer} from '../style/style_layer/fill_extrusion_style_layer.ts';
import {isFillStyleLayer} from '../style/style_layer/fill_style_layer.ts';
import {isLineStyleLayer} from '../style/style_layer/line_style_layer.ts';

import type {Tile} from '../tile/tile.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';
import type {Style} from '../style/style.ts';
import type {Terrain} from '../render/terrain.ts';
import type {Texture} from './texture.ts';
import type {StyleLayer} from '../style/style_layer.ts';
import type {Painter, RTTObject} from '../render/painter.ts';
import type {FrameRenderContext} from '../render/frame_render_context.ts';

/**
 * lookup table which layers should rendered to texture
 */
const LAYERS_TO_TEXTURES: { [keyof in StyleLayer['type']]?: boolean } = {
    background: true,
    fill: true,
    line: true,
    raster: true,
    hillshade: true,
    'color-relief': true
};

/**
 * Whether the layer is drawn into the terrain tiles' textures rather than onto the map: the layer types above, and
 * custom layers that implement `renderToTerrainTile`.
 */
export function isRenderedToTexture(layer: StyleLayer): boolean {
    if (isCustomStyleLayer(layer)) return layer.implementation.renderToTerrainTile !== undefined;
    return LAYERS_TO_TEXTURES[layer.type] === true;
}

function drawsGroundOcclusion(layer: StyleLayer): layer is FillExtrusionStyleLayer {
    return isFillExtrusionStyleLayer(layer) && layer.hasGroundOcclusion();
}

function createRenderStack(style: Style, layerIds: string[]): RenderStack {
    const sources: string[] = [];
    const revisions: Record<string, number> = {};
    for (const layerId of layerIds) {
        const layer = style._layers[layerId];
        if (isCustomStyleLayer(layer)) {
            revisions[`custom-layer:${layer.id}`] = layer.implementation.terrainTileRevision ?? 0;
            continue;
        }
        if (!layer.source || layer.source in revisions) continue;
        const tileManager = style.tileManagers[layer.source];
        if (!tileManager) continue;
        sources.push(layer.source);
        revisions[layer.source] = tileManager.getState().revision;
    }
    return {layerIds: layerIds.join(), sources, revisions};
}

/**
 * Returns the ids of the layers in each render stack, a run of layers rendered to texture separated by layers
 * that are not, plus the layers up to the next stack that draw ground occlusion into it.
 */
function getRenderStackLayerIds(style: Style, layerIds: string[]): string[][] {
    const stackLayerIds: string[][] = [];
    let prevRenderedToTexture = false;
    for (const layerId of layerIds) {
        const layer = style._layers[layerId];
        const renderedToTexture = isRenderedToTexture(layer);
        if (renderedToTexture && !prevRenderedToTexture) stackLayerIds.push([]);
        if (renderedToTexture || (stackLayerIds.length > 0 && drawsGroundOcclusion(layer))) {
            stackLayerIds[stackLayerIds.length - 1].push(layerId);
        }
        prevRenderedToTexture = renderedToTexture;
    }
    return stackLayerIds;
}

/**
 * @internal
 * Renders RTT-eligible layers into per-tile cached textures, then drapes
 * them onto the terrain mesh. Slots live on each Tile so their lifetime
 * tracks the tile itself; the underlying FBO+texture handles are recycled
 * via the painter's RTT pool.
 */
export class RenderToTexture {
    painter: Painter;
    terrain: Terrain;
    /** RTT texture dimension in pixels (tile size × terrain quality factor). */
    rttSize: number;
    /**
     * coordsAscending contains a list of all tiles which should be rendered for one render-to-texture tile
     * e.g. render 4 raster-tiles with size 256px to the 512px render-to-texture tile
     */
    _coordsAscending: {[_: string]: {[_:string]: OverscaledTileID[]}};
    /**
     * store for render-stacks
     * a render stack is a set of layers which should be rendered into one texture
     * every stylesheet can have multiple stacks. A new stack is created if layers which should
     * not rendered to texture sit between layers which should rendered to texture. e.g. hillshading or symbols
     */
    _stacks: string[][];
    /** Per render stack, the layers after it that draw ground occlusion into it. */
    _groundOcclusionLayerIds: string[][];
    /**
     * whether the previous processed layer was rendered to texture, to check if a new stack is needed
     */
    _prevRenderedToTexture: boolean;
    /**
     * a list of tiles that can potentially rendered
     */
    _renderableTiles: Tile[];
    /**
     * a list of tiles that should be rendered to screen in the next render-call
     */
    _rttTiles: Tile[];
    /**
     * a list of all layer-ids which should be rendered
     */
    _renderableLayerIds: string[];
    /**
     * the zoom of the previous prepareForRender call
     */
    _lastPrepareZoom: number;
    /**
     * whether the render loop needs a follow-up frame to refresh cached textures that were kept this frame:
     * textures rendered at another zoom, and stale textures beyond the per-frame budget.
     */
    needsFollowUpFrame: boolean = false;
    constructor(painter: Painter, terrain: Terrain) {
        this.painter = painter;
        this.terrain = terrain;
        this.rttSize = terrain.tileManager.tileSize * terrain.qualityFactor;
    }

    getTexture(tile: Tile): Texture {
        return tile.getRTT(this._stacks.length - 1).texture;
    }

    /**
     * Collects the frame's tiles, layers and source fingerprints and releases the textures that need
     * re-rendering. Textures that differ only by zoom are kept while the zoom is changing or the map is moving
     * and re-rendered one tile per frame once it has stopped, nearest to the camera first; textures with other
     * source tiles under them are re-rendered one per frame too, `needsFollowUpFrame` bringing in the rest.
     * Textures whose visible layer set changed (a layer entered or left its zoom range) are kept while the zoom
     * is changing and then all re-rendered in the same frame, since a tile-by-tile change would show; a source
     * data change re-renders immediately.
     */
    prepareForRender(style: Style, zoom: number, isMoving: boolean): void {
        const zoomChanged = zoom !== this._lastPrepareZoom;
        this._lastPrepareZoom = zoom;
        this._stacks = [];
        this._prevRenderedToTexture = false;
        this._rttTiles = [];
        this._renderableTiles = this.terrain.tileManager.getRenderableTiles();
        this._renderableLayerIds = style._order.filter(id => !style._layers[id].isHidden(zoom));
        const stackLayerIds = getRenderStackLayerIds(style, this._renderableLayerIds);
        const stacks = stackLayerIds.map(ids => createRenderStack(style, ids));
        this._groundOcclusionLayerIds = stackLayerIds.map(layerIds => layerIds.filter(id => !isRenderedToTexture(style._layers[id])));
        if (this.painter.groundOcclusionFbo && !this._groundOcclusionLayerIds.some(ids => ids.length > 0)) {
            this.painter.groundOcclusionFbo.destroy();
            this.painter.groundOcclusionFbo = null;
        }

        const rttSourceIds = new Set<string>();
        for (const stack of stacks) {
            for (const source of stack.sources) rttSourceIds.add(source);
        }

        this._coordsAscending = {};
        for (const sourceId of rttSourceIds) {
            const tileManager = style.tileManagers[sourceId];
            this._coordsAscending[sourceId] = {};
            const coordsAscending = this._coordsAscending[sourceId];
            const source = tileManager.getSource();
            const terrainTileRanges = source instanceof ImageSource ? source.terrainTileRanges : null;
            for (const tileID of tileManager.getVisibleCoordinates()) {
                const keys = this.terrain.tileManager.getTerrainCoords(tileID, terrainTileRanges);
                for (const key in keys) {
                    coordsAscending[key] ||= [];
                    coordsAscending[key].push(keys[key]);
                }
            }
        }

        // check tiles to render
        this.needsFollowUpFrame = false;
        const moving = zoomChanged || isMoving;
        let staleTileReleased = false;
        for (const tile of this._renderableTiles) {
            const difference = this._textureDifference(tile, stacks, zoom);
            if (difference === 'none') continue;
            if ((difference === 'zoom' && moving) || (difference === 'visibleLayers' && zoomChanged)) {
                this.needsFollowUpFrame = true;
            } else if (difference === 'zoom' || difference === 'sourceTiles') {
                if (staleTileReleased) this.needsFollowUpFrame = true;
                else this._releaseChangedTextures(tile, stacks, zoom);
                staleTileReleased = true;
            } else {
                this._releaseChangedTextures(tile, stacks, zoom);
            }
        }
    }

    /**
     * Releases the tile's textures of stacks that changed or that the layers no longer form.
     */
    _releaseChangedTextures(tile: Tile, stacks: RenderStack[], zoom: number): void {
        for (const [stackIndex, obj] of tile.rttObjects.entries()) {
            if (!obj) continue;
            if (this._stackDifference(tile, obj, stacks[stackIndex], zoom) !== 'none') {
                tile.releaseRTTStack(this.painter, stackIndex);
            }
        }
    }

    /**
     * The most severe difference, over the sources rendered to texture, between the tile's cached textures
     * and what this frame would render into them.
     */
    _textureDifference(tile: Tile, stacks: RenderStack[], zoom: number): RTTDifference {
        let worst: RTTDifference = 'none';
        for (const [stackIndex, obj] of tile.rttObjects.entries()) {
            if (!obj) continue;
            const difference = this._stackDifference(tile, obj, stacks[stackIndex], zoom);
            if (RTT_DIFFERENCES.indexOf(difference) > RTT_DIFFERENCES.indexOf(worst)) worst = difference;
        }
        return worst;
    }

    _stackDifference(tile: Tile, obj: RTTObject, stack: RenderStack | undefined, zoom: number): RTTDifference {
        if (!stack) return 'visibleLayers';
        return RTTFingerprint.fromStack(stack, tile.tileID.key, this._coordsAscending, zoom).difference(obj.fingerprint);
    }

    _stackDrawsIntoTile(tile: Tile, style: Style, layerIds: string[]): boolean {
        for (const layerId of layerIds) {
            const layer = style._layers[layerId];
            if (!layer.source) return true;
            const coords = this._coordsAscending[layer.source]?.[tile.tileID.key];
            if (!coords?.length) continue;
            if (!isFillStyleLayer(layer) && !isLineStyleLayer(layer)) return true;
            const tileManager = style.tileManagers[layer.source];
            if (coords.some(coord => tileManager.getTile(coord).getBucket(layer) !== undefined)) return true;
        }
        return false;
    }

    /**
     * due that switching textures is relatively slow, the render
     * layer-by-layer context is not practicable. To bypass this problem
     * this lines of code stack all layers and later render all at once.
     * Because of the stylesheet possibility to mixing render-to-texture layers
     * and 'live'-layers (f.e. symbols) it is necessary to create more stacks. For example
     * a symbol-layer is in between of fill-layers.
     * @param layer - the layer to render
     * @param style - the style the stacked layers and their tile managers come from
     * @param frameRenderContext - shared state for the current render
     * @returns if true layer is rendered to texture, otherwise false
     */
    renderLayer(layer: StyleLayer, style: Style, frameRenderContext: FrameRenderContext): boolean {
        if (layer.isHidden(frameRenderContext.projectedCamera.zoom)) return false;

        const renderedToTexture = isRenderedToTexture(layer);
        const painter = this.painter;
        const isLastLayer = this._renderableLayerIds[this._renderableLayerIds.length - 1] === layer.id;

        // remember background, fill, line & raster layer to render into a stack
        if (renderedToTexture) {
            // create a new stack if previous layer was not rendered to texture (f.e. symbols)
            if (!this._prevRenderedToTexture) this._stacks.push([]);
            // push current render-to-texture layer to render-stack
            this._prevRenderedToTexture = true;
            this._stacks[this._stacks.length - 1].push(layer.id);
            // rendering is done later, all in once
            if (!isLastLayer) return true;
        }

        // in case a stack is finished render all collected stack-layers into a texture
        if (this._prevRenderedToTexture || (renderedToTexture && isLastLayer)) {
            this._prevRenderedToTexture = renderedToTexture;
            const stackIndex = this._stacks.length - 1, layers = this._stacks[stackIndex] || [];
            const groundOcclusionLayerIds = this._groundOcclusionLayerIds[stackIndex];
            let renderStack: RenderStack | undefined;
            frameRenderContext.isRenderingToTexture = true;
            setFrameUniformWorldSize(painter.context.frameUniformBuffer, this.rttSize, this.rttSize);
            for (const tile of this._renderableTiles) {
                if (stackIndex > 0 && !tile.getRTT(stackIndex) && !this._stackDrawsIntoTile(tile, style, layers)) continue;
                this._rttTiles.push(tile);
                // Cache hit: this tile already has a RTT object for this stack from a previous frame.
                if (tile.getRTT(stackIndex)) continue;
                const obj = tile.acquireRTT(painter, stackIndex, this.rttSize);
                painter.bindRTT(obj);
                painter.context.clear({color: Color.transparent, stencil: 0});
                frameRenderContext.invalidateTileClippingMasks();
                for (const layerId of layers) {
                    const layer = style._layers[layerId];
                    const coords = layer.source ? this._coordsAscending[layer.source][tile.tileID.key] : [tile.tileID];
                    painter.context.viewport.set([0, 0, this.rttSize, this.rttSize]);
                    frameRenderContext.renderTileClippingMasks(layer, coords);
                    painter.renderLayer(painter, style.tileManagers[layer.source], layer, coords, frameRenderContext);
                }
                if (groundOcclusionLayerIds?.length) {
                    drawFillExtrusionGroundOcclusionToTexture(painter, style, groundOcclusionLayerIds, this._coordsAscending, tile.tileID.key, obj, frameRenderContext);
                }
                renderStack ||= createRenderStack(style, groundOcclusionLayerIds?.length ? [...layers, ...groundOcclusionLayerIds] : layers);
                obj.fingerprint = RTTFingerprint.fromStack(renderStack, tile.tileID.key, this._coordsAscending, this._lastPrepareZoom);
                obj.texture.generateMipmap();
            }
            frameRenderContext.isRenderingToTexture = false;
            setFrameUniformWorldSize(painter.context.frameUniformBuffer, painter.context.gl.drawingBufferWidth, painter.context.gl.drawingBufferHeight);
            if (this._rttTiles.length > 0) drawTerrain(this.painter, this.terrain, this._rttTiles, frameRenderContext);
            this._rttTiles = [];

            return renderedToTexture;
        }

        return false;
    }

}
