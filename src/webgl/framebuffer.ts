import {ColorAttachment, DepthAttachment, DepthStencilAttachment} from './value.ts';

import type {WebGL2Context} from './context.ts';
import type {RenderTextureFormat, TextureFilter} from '../render/texture_settings.ts';
import type {Framebuffer} from '../render/context.ts';

/**
 * @internal
 * A framebuffer holder object
 */
export class WebGL2Framebuffer implements Framebuffer {
    context: WebGL2Context;
    width: number;
    height: number;
    framebuffer: WebGLFramebuffer;
    colorAttachment: ColorAttachment;
    depthAttachment: DepthAttachment;
    private ownedColorTexture?: WebGLTexture;
    /** Drawn into in place of the color texture, which `resolveMultisampled` then fills from it. */
    private multisampled?: {framebuffer: WebGLFramebuffer; renderbuffer: WebGLRenderbuffer};

    constructor(context: WebGL2Context, width: number, height: number, hasDepth: boolean, hasStencil: boolean) {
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

    /**
     * Creates a color attachment as `createColorAttachment` does, with a buffer of up to `maxSamples`
     * samples to each pixel to draw into through `bindMultisampled`. Where the device has no such
     * buffer for `format`, drawing goes straight to the color texture.
     */
    createMultisampledColorAttachment(format: RenderTextureFormat, filter: TextureFilter, maxSamples: number): void {
        this.createColorAttachment(format, filter);
        const {context} = this;
        const renderbuffer = context.createMultisampledRenderbuffer(format, this.width, this.height, maxSamples);
        if (!renderbuffer) return;

        const gl = context.gl;
        const framebuffer = gl.createFramebuffer();
        context.bindFramebuffer.set(framebuffer);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, renderbuffer);
        this.multisampled = {framebuffer, renderbuffer};
    }

    /** Binds the multisampled buffer to draw into, or the framebuffer itself if it has none. */
    bindMultisampled(): void {
        this.context.bindFramebuffer.set(this.multisampled?.framebuffer ?? this.framebuffer);
    }

    /** Fills each pixel of the color texture with the mean of its samples in the multisampled buffer. */
    resolveMultisampled(): void {
        if (!this.multisampled) return;
        const {context, width, height} = this;
        const gl = context.gl;
        context.bindFramebuffer.set(this.framebuffer);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.multisampled.framebuffer);
        gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.framebuffer);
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

        if (this.multisampled) {
            gl.deleteRenderbuffer(this.multisampled.renderbuffer);
            gl.deleteFramebuffer(this.multisampled.framebuffer);
        }

        if (this.depthAttachment) {
            const renderbuffer = this.depthAttachment.get();
            if (renderbuffer) gl.deleteRenderbuffer(renderbuffer);
        }

        gl.deleteFramebuffer(this.framebuffer);
    }
}
