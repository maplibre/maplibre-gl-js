import type {Style} from '../style/style.ts';
import type {StyleLayer} from '../style/style_layer.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';
import type {FrameRenderContext} from './frame_render_context.ts';

/**
 * Interface for render-to-texture implementations.
 * The painter uses this interface — concrete implementations live in backend folders (webgl/, webgpu/).
 */
export interface IRenderToTexture {
    /**
     * Whether the render loop needs a follow-up frame to refresh cached textures that were kept this frame:
     * textures rendered at another zoom, and stale textures beyond the per-frame budget.
     */
    needsFollowUpFrame: boolean;
    /**
     * @param terrainTileIDs - the terrain tiles in view, nearest to the camera first
     */
    prepareForRender(style: Style, zoom: number, isMoving: boolean, terrainTileIDs: OverscaledTileID[]): void;
    renderLayer(layer: StyleLayer, style: Style, frameRenderContext: FrameRenderContext): boolean;
    getTexture(tileID: OverscaledTileID): any;
    /**
     * Releases the textures of a terrain tile, its ancestors and its descendants, or of every terrain tile, so they
     * are rendered again.
     */
    release(tileID?: OverscaledTileID): void;
    /** Frees the textures no terrain tile holds. */
    freeUnusedTextures(): void;
    destroy(): void;
}
