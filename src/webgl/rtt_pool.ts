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
    _context: Context;
    /**
     * A pool of recyclable {@link RTTObject}s (textures only; the FBO is shared).
     */
    _recyclePool: RTTObject[] = [];
    /**
     * Shared FBO used by all RTT render passes. The color attachment is
     * swapped to the target RTTObject's texture via {@link bind}.
     * Created lazily on first use.
     */
    _sharedFbo: {
        fbo: Framebuffer;
        depthRenderbuffer: WebGLRenderbuffer;
        size: number;
    } | null = null;

    constructor(context: Context) {
        this._context = context;
    }

    acquire(size: number): RTTObject {
        const gl = this._context.gl;
        const obj = this._recyclePool.pop();
        if (obj) {
            if (obj.size !== size) {
                obj.texture.update({width: size, height: size, data: null}, {premultiply: false, useMipmap: true});
                obj.texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_LINEAR);
                if (this._context.extTextureFilterAnisotropic) {
                    gl.texParameterf(gl.TEXTURE_2D, this._context.extTextureFilterAnisotropic.TEXTURE_MAX_ANISOTROPY_EXT, this._context.extTextureFilterAnisotropicMax);
                }
                obj.size = size;
            }
            return obj;
        }
        const texture = this._context.createTexture({width: size, height: size, data: null}, gl.RGBA, {premultiply: false, useMipmap: true});
        texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_LINEAR);
        if (this._context.extTextureFilterAnisotropic) {
            gl.texParameterf(gl.TEXTURE_2D, this._context.extTextureFilterAnisotropic.TEXTURE_MAX_ANISOTROPY_EXT, this._context.extTextureFilterAnisotropicMax);
        }
        return {texture, size};
    }

    /**
     * Binds the shared RTT FBO with the given RTTObject's texture attached
     * as color target. Creates / resizes the shared FBO and depth-stencil
     * renderbuffer lazily.
     */
    bind(obj: RTTObject): void {
        const gl = this._context.gl;
        const size = obj.size;

        // Lazy-create the shared FBO + depth-stencil renderbuffer
        if (!this._sharedFbo) {
            const fbo = this._context.createFramebuffer(size, size, true, true);
            const depthRenderbuffer = this._context.createRenderbuffer(gl.DEPTH_STENCIL, size, size);
            fbo.depthAttachment.set(depthRenderbuffer);
            this._sharedFbo = {fbo, depthRenderbuffer, size};
        }

        // Resize the shared depth-stencil renderbuffer if needed
        if (this._sharedFbo.size !== size) {
            this._context.bindRenderbuffer.set(this._sharedFbo.depthRenderbuffer);
            gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_STENCIL, size, size);
            this._context.bindRenderbuffer.set(null);
            this._sharedFbo.fbo.width = size;
            this._sharedFbo.fbo.height = size;
            this._sharedFbo.size = size;
        }

        // Swap in the target texture and bind
        this._sharedFbo.fbo.colorAttachment.set(obj.texture.texture);
        this._context.bindFramebuffer.set(this._sharedFbo.fbo.framebuffer);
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
        if (!this._sharedFbo) return;
        // Detach so Framebuffer.destroy() doesn't delete the texture/renderbuffer
        // that we already manage separately.
        this._sharedFbo.fbo.colorAttachment.set(null);
        this._sharedFbo.fbo.depthAttachment.set(null);
        const gl = this._context.gl;
        gl.deleteRenderbuffer(this._sharedFbo.depthRenderbuffer);
        gl.deleteFramebuffer(this._sharedFbo.fbo.framebuffer);
        this._sharedFbo = null;
    }
}
