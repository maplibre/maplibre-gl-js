import {ColorAttachment, DepthAttachment, DepthStencilAttachment} from './value.ts';

import type {Context} from './context.ts';
import type {RenderTextureFormat, TextureFilter} from '../render/texture_settings.ts';

/**
 * @internal
 * A framebuffer holder object
 */
export class Framebuffer {
    context: Context;
    width: number;
    height: number;
    framebuffer: WebGLFramebuffer;
    colorAttachment: ColorAttachment;
    depthAttachment: DepthAttachment;
    private ownedColorTexture?: WebGLTexture;

    constructor(context: Context, width: number, height: number, hasDepth: boolean, hasStencil: boolean) {
        this.context = context;
        this.width = width;
        this.height = height;
        const gl = context.gl;
        const fbo = this.framebuffer = gl.createFramebuffer();

        this.colorAttachment = new ColorAttachment(context, fbo);
        if (hasDepth) {
            this.depthAttachment = hasStencil ? new DepthStencilAttachment(context, fbo) : new DepthAttachment(context, fbo);
        } else if (hasStencil) {
            throw new Error('Stencil cannot be set without depth');
        }
    }

    /** Only textures created here are released with the framebuffer. */
    createColorAttachment(format: RenderTextureFormat, filter: TextureFilter): void {
        this.ownedColorTexture = this.context.createRenderTexture(format, this.width, this.height, filter);
        this.colorAttachment.set(this.ownedColorTexture);
    }

    /** Resizes the depth-stencil buffer and any owned rgba8unorm texture. */
    resizeOffscreenTarget(width: number, height: number): void {
        const {context} = this;
        if (this.ownedColorTexture) {
            context.gl.bindTexture(context.gl.TEXTURE_2D, this.ownedColorTexture);
            context.resizeBoundRenderTexture(width, height);
        }
        context.resizeRenderbuffer(this.depthAttachment.get(), context.gl.DEPTH_STENCIL, width, height);
        this.width = width;
        this.height = height;
    }

    /** Binds the color attachment to the active texture unit for sampling. */
    bindColorTexture(): void {
        const gl = this.context.gl;
        gl.bindTexture(gl.TEXTURE_2D, this.colorAttachment.get());
    }

    destroy(): void {
        const gl = this.context.gl;

        if (this.ownedColorTexture) gl.deleteTexture(this.ownedColorTexture);

        if (this.depthAttachment) {
            const renderbuffer = this.depthAttachment.get();
            if (renderbuffer) gl.deleteRenderbuffer(renderbuffer);
        }

        gl.deleteFramebuffer(this.framebuffer);
    }
}
