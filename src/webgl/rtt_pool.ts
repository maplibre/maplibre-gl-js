import {TERRAIN_MINIFICATION} from '../render/texture_settings.ts';

import type {Context} from './context.ts';
import type {Framebuffer} from './framebuffer.ts';
import type {RTTFingerprint} from './rtt_fingerprint.ts';
import type {Texture} from './texture.ts';

/**
 * Holds the texture used to render a 2D tile so it can be draped over 3D
 * terrain. All RTTObjects share a single FBO owned by the {@link RTTPool}; the
 * texture is swapped in via {@link RTTPool.bind} before each render pass.
 * Held by a terrain tile while in use, recycled via {@link RTTPool.release} when
 * the tile no longer needs it.
 */
export type RTTObject = {
    texture: Texture;
    size: number;
    fingerprint?: RTTFingerprint;
};

/**
 * @internal
 * The textures terrain tiles are rendered into, and the framebuffer they share.
 */
export class RTTPool {
    private readonly _context: Context;
    /**
     * A pool of recyclable {@link RTTObject}s (textures only; the FBO is shared).
     */
    private readonly _recyclePool: RTTObject[] = [];
    /**
     * Shared FBO used by all RTT render passes. The color attachment is
     * swapped to the target RTTObject's texture via {@link bind}.
     * Created lazily on first use.
     */
    private _sharedFbo: Framebuffer | null = null;

    constructor(context: Context) {
        this._context = context;
    }

    acquire(size: number): RTTObject {
        const obj = this._recyclePool.pop();
        if (obj) {
            if (obj.size !== size) {
                obj.texture.update({width: size, height: size, data: null}, {premultiply: false, useMipmap: true});
                obj.texture.bind('linear', 'clamp-to-edge', TERRAIN_MINIFICATION);
                obj.texture.setAnisotropicFiltering(true);
                obj.size = size;
            }
            return obj;
        }
        const texture = this._context.createTexture({width: size, height: size, data: null}, 'rgba', {premultiply: false, useMipmap: true});
        texture.bind('linear', 'clamp-to-edge', TERRAIN_MINIFICATION);
        texture.setAnisotropicFiltering(true);
        return {texture, size};
    }

    /** Binds the shared framebuffer with the tile's texture as its color attachment. */
    bind(obj: RTTObject): void {
        this._sharedFbo = this._context.bindOffscreenTarget(this._sharedFbo, {
            width: obj.size, height: obj.size, colorTexture: obj.texture
        });
    }

    release(obj: RTTObject): void {
        obj.fingerprint = undefined;
        this._recyclePool.push(obj);
    }

    /**
     * Destroys the pooled {@link RTTObject}s, the drapes no tile holds. Called at the end of a frame at rest,
     * when they would otherwise stay resident until the next gesture reuses them.
     */
    clear(): void {
        for (const obj of this._recyclePool) {
            obj.texture.destroy();
        }
        this._recyclePool.length = 0;
    }

    /**
     * Frees the pooled drapes and the shared render-to-texture FBO. Called when terrain is removed, after its tiles
     * released their drapes.
     */
    destroy(): void {
        this.clear();
        this._sharedFbo?.destroy();
        this._sharedFbo = null;
    }
}
