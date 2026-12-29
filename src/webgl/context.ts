import {WebGL2IndexBuffer} from './index_buffer.ts';
import {WebGL2VertexBuffer} from './vertex_buffer.ts';
import {WebGL2Framebuffer} from './framebuffer.ts';
import {WebGL2Texture, glTextureFilter} from './texture.ts';
import {WebGL2Program} from './program.ts';
import {programUniforms} from './program/program_uniforms.ts';
import {shaders} from '../shaders/shaders.ts';
import {createProjectionUniformBuffer, destroyProjectionUniformBuffers, releaseProjectionUniformBuffers} from './projection_uniform_buffer.ts';
import {createFrameUniformBuffer} from './frame_uniform_buffer.ts';
import {createTerrainUniformBuffer} from './terrain_uniform_buffer.ts';
import {ColorMode} from '../gfx/color_mode.ts';
import {deepEqual} from '../util/util.ts';
import {ClearColor, ClearDepth, ClearStencil, ColorMask, DepthMask, StencilMask, StencilFunc, StencilOp, StencilTest, DepthRange, DepthTest, DepthFunc, Blend, BlendFunc, BlendColor, BlendEquation, CullFace, CullFaceSide, FrontFace, ProgramValue, ActiveTextureUnit, Viewport, BindFramebuffer, BindRenderbuffer, BindTexture, BindVertexBuffer, BindElementBuffer, BindVertexArray, PixelStoreUnpack, PixelStoreUnpackPremultiplyAlpha, PixelStoreUnpackFlipY} from './value.ts';

import type {ViewportType} from '../gfx/types.ts';
import type {DepthMode} from '../gfx/depth_mode.ts';
import type {RenderTextureFormat, TextureFilter, TextureFormat, TextureImage, TextureOptions} from '../render/texture_settings.ts';
import type {StencilMode} from '../gfx/stencil_mode.ts';
import type {CullFaceMode} from '../gfx/cull_face_mode.ts';
import type {UniformBindings} from './uniform_binding.ts';
import type {UniformBuffer} from './uniform_buffer.ts';
import type {TriangleIndexArray, LineIndexArray, LineStripIndexArray} from '../data/index_array_type.ts';
import type {
    StructArray,
    StructArrayMember
} from '../util/struct_array.ts';
import type {Color} from '@maplibre/maplibre-gl-style-spec';
import type {Context, ProgramVariant} from '../render/context.ts';

type ClearArgs = {
    color?: Color;
    depth?: number;
    stencil?: number;
};

/** Returns the sized WebGL format that holds `format`. */
function glRenderFormat(gl: WebGL2RenderingContext, format: RenderTextureFormat): GLenum {
    switch (format) {
        case 'rg8unorm': return gl.RG8;
        case 'rgba8unorm': return gl.RGBA8;
        case 'r16float': return gl.R16F;
        case 'rg16float': return gl.RG16F;
        case 'rgba16float': return gl.RGBA16F;
    }
}

/**
 * @internal
 * A webgl wrapper class to allow injection, mocking and abstraction
 */
export class WebGL2Context implements Context {
    gl: WebGL2RenderingContext;

    currentNumAttributes: number;
    maxTextureSize: number;

    clearColor: ClearColor;
    clearDepth: ClearDepth;
    clearStencil: ClearStencil;
    colorMask: ColorMask;
    depthMask: DepthMask;
    stencilMask: StencilMask;
    stencilFunc: StencilFunc;
    stencilOp: StencilOp;
    stencilTest: StencilTest;
    depthRange: DepthRange;
    depthTest: DepthTest;
    depthFunc: DepthFunc;
    blend: Blend;
    blendFunc: BlendFunc;
    blendColor: BlendColor;
    blendEquation: BlendEquation;
    cullFace: CullFace;
    cullFaceSide: CullFaceSide;
    frontFace: FrontFace;
    program: ProgramValue;
    activeTexture: ActiveTextureUnit;
    viewport: Viewport;
    bindFramebuffer: BindFramebuffer;
    bindRenderbuffer: BindRenderbuffer;
    bindTexture: BindTexture;
    bindVertexBuffer: BindVertexBuffer;
    bindElementBuffer: BindElementBuffer;
    bindVertexArray: BindVertexArray;
    pixelStoreUnpack: PixelStoreUnpack;
    pixelStoreUnpackPremultiplyAlpha: PixelStoreUnpackPremultiplyAlpha;
    pixelStoreUnpackFlipY: PixelStoreUnpackFlipY;
    boundUniformBuffers: WebGLBuffer[];
    projectionUniformBuffer: UniformBuffer;
    keyedProjectionUniformBuffers: Map<string, UniformBuffer>;
    freeProjectionUniformBuffers: UniformBuffer[];
    terrainUniformBuffer: UniformBuffer;
    frameUniformBuffer: UniformBuffer;

    extTextureFilterAnisotropic: EXT_texture_filter_anisotropic | null;
    extTextureFilterAnisotropicMax?: GLfloat;

    private framebufferCopy: {texture: WebGLTexture; width: number; height: number} | null = null;

    constructor(gl: WebGL2RenderingContext) {
        this.gl = gl;
        this.clearColor = new ClearColor(this);
        this.clearDepth = new ClearDepth(this);
        this.clearStencil = new ClearStencil(this);
        this.colorMask = new ColorMask(this);
        this.depthMask = new DepthMask(this);
        this.stencilMask = new StencilMask(this);
        this.stencilFunc = new StencilFunc(this);
        this.stencilOp = new StencilOp(this);
        this.stencilTest = new StencilTest(this);
        this.depthRange = new DepthRange(this);
        this.depthTest = new DepthTest(this);
        this.depthFunc = new DepthFunc(this);
        this.blend = new Blend(this);
        this.blendFunc = new BlendFunc(this);
        this.blendColor = new BlendColor(this);
        this.blendEquation = new BlendEquation(this);
        this.cullFace = new CullFace(this);
        this.cullFaceSide = new CullFaceSide(this);
        this.frontFace = new FrontFace(this);
        this.program = new ProgramValue(this);
        this.activeTexture = new ActiveTextureUnit(this);
        this.viewport = new Viewport(this);
        this.bindFramebuffer = new BindFramebuffer(this);
        this.bindRenderbuffer = new BindRenderbuffer(this);
        this.bindTexture = new BindTexture(this);
        this.bindVertexBuffer = new BindVertexBuffer(this);
        this.bindElementBuffer = new BindElementBuffer(this);
        this.bindVertexArray = new BindVertexArray(this);
        this.pixelStoreUnpack = new PixelStoreUnpack(this);
        this.pixelStoreUnpackPremultiplyAlpha = new PixelStoreUnpackPremultiplyAlpha(this);
        this.pixelStoreUnpackFlipY = new PixelStoreUnpackFlipY(this);

        this.extTextureFilterAnisotropic = gl.getExtension('EXT_texture_filter_anisotropic');

        if (this.extTextureFilterAnisotropic) {
            this.extTextureFilterAnisotropicMax = gl.getParameter(this.extTextureFilterAnisotropic.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
        }

        this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);

        gl.getExtension('EXT_color_buffer_half_float');
        gl.getExtension('EXT_color_buffer_float');

        this.boundUniformBuffers = [];
        this.projectionUniformBuffer = createProjectionUniformBuffer(this);
        this.keyedProjectionUniformBuffers = new Map();
        this.freeProjectionUniformBuffers = [];
        this.terrainUniformBuffer = createTerrainUniformBuffer(this);
        this.frameUniformBuffer = createFrameUniformBuffer(this);
    }

    destroy(): void {
        if (this.framebufferCopy) {
            this.gl.deleteTexture(this.framebufferCopy.texture);
            this.framebufferCopy = null;
        }
        destroyProjectionUniformBuffers(this);
        this.terrainUniformBuffer.destroy();
        this.frameUniformBuffer.destroy();
    }

    beginFrame(): void {
        releaseProjectionUniformBuffers(this);
    }

    loseContext(): void {
        const extension = this.gl.getExtension('WEBGL_lose_context');
        if (extension?.loseContext) extension.loseContext();
    }

    setDefault(): void {
        this.unbindVAO();

        this.clearColor.setDefault();
        this.clearDepth.setDefault();
        this.clearStencil.setDefault();
        this.colorMask.setDefault();
        this.depthMask.setDefault();
        this.stencilMask.setDefault();
        this.stencilFunc.setDefault();
        this.stencilOp.setDefault();
        this.stencilTest.setDefault();
        this.depthRange.setDefault();
        this.depthTest.setDefault();
        this.depthFunc.setDefault();
        this.blend.setDefault();
        this.blendFunc.setDefault();
        this.blendColor.setDefault();
        this.blendEquation.setDefault();
        this.cullFace.setDefault();
        this.cullFaceSide.setDefault();
        this.frontFace.setDefault();
        this.program.setDefault();
        this.activeTexture.setDefault();
        this.bindFramebuffer.setDefault();
        this.pixelStoreUnpack.setDefault();
        this.pixelStoreUnpackPremultiplyAlpha.setDefault();
        this.pixelStoreUnpackFlipY.setDefault();
    }

    setDirty(): void {
        this.clearColor.dirty = true;
        this.clearDepth.dirty = true;
        this.clearStencil.dirty = true;
        this.colorMask.dirty = true;
        this.depthMask.dirty = true;
        this.stencilMask.dirty = true;
        this.stencilFunc.dirty = true;
        this.stencilOp.dirty = true;
        this.stencilTest.dirty = true;
        this.depthRange.dirty = true;
        this.depthTest.dirty = true;
        this.depthFunc.dirty = true;
        this.blend.dirty = true;
        this.blendFunc.dirty = true;
        this.blendColor.dirty = true;
        this.blendEquation.dirty = true;
        this.cullFace.dirty = true;
        this.cullFaceSide.dirty = true;
        this.frontFace.dirty = true;
        this.program.dirty = true;
        this.activeTexture.dirty = true;
        this.viewport.dirty = true;
        this.bindFramebuffer.dirty = true;
        this.bindRenderbuffer.dirty = true;
        this.bindTexture.dirty = true;
        this.bindVertexBuffer.dirty = true;
        this.bindElementBuffer.dirty = true;
        this.bindVertexArray.dirty = true;
        this.pixelStoreUnpack.dirty = true;
        this.pixelStoreUnpackPremultiplyAlpha.dirty = true;
        this.pixelStoreUnpackFlipY.dirty = true;
        this.boundUniformBuffers = [];
    }

    /**
     * Reset some GL state to default values before handing users the raw context, as we do for
     * custom layers and WebGL style images, to avoid hard-to-debug bugs in their code.
     *
     * MapLibre restores all of its own state afterwards, so the only state worth resetting first
     * is state users would be surprised to find dirty: `CULL_FACE`, `TEXTURE0` and the three
     * `UNPACK_` settings, whose defaults are meaningful enough that most code assumes them.
     * The vertex array is unbound rather than reset, so that MapLibre never has to track it and
     * a user's `vertexAttribPointer` calls cannot land on one of ours.
     */
    setCustomLayerDefaults(): void {
        this.unbindVAO();

        this.cullFace.setDefault();
        this.activeTexture.setDefault();
        this.pixelStoreUnpack.setDefault();
        this.pixelStoreUnpackPremultiplyAlpha.setDefault();
        this.pixelStoreUnpackFlipY.setDefault();
    }

    createIndexBuffer(array: TriangleIndexArray | LineIndexArray | LineStripIndexArray, dynamicDraw?: boolean): WebGL2IndexBuffer {
        return new WebGL2IndexBuffer(this, array, dynamicDraw);
    }

    createVertexBuffer(array: StructArray, attributes: readonly StructArrayMember[], dynamicDraw?: boolean): WebGL2VertexBuffer {
        return new WebGL2VertexBuffer(this, array, attributes, dynamicDraw);
    }

    createTexture(image: TextureImage, format: TextureFormat, options?: TextureOptions | null): WebGL2Texture {
        return new WebGL2Texture(this, image, format, options);
    }

    createRenderbuffer(storageFormat: number, width: number, height: number): WebGLRenderbuffer {
        const renderbuffer = this.gl.createRenderbuffer();
        this.resizeRenderbuffer(renderbuffer, storageFormat, width, height);
        return renderbuffer;
    }

    createProgram(variant: ProgramVariant): WebGL2Program<UniformBindings> {
        return new WebGL2Program(
            this,
            shaders[variant.name],
            variant.programConfiguration,
            programUniforms[variant.name],
            variant.showOverdrawInspector,
            variant.useTerrain,
            variant.projectionShaderVariant.prelude,
            variant.projectionShaderVariant.define,
            variant.defines
        );
    }

    resizeRenderbuffer(renderbuffer: WebGLRenderbuffer, storageFormat: number, width: number, height: number): void {
        const gl = this.gl;
        this.bindRenderbuffer.set(renderbuffer);
        gl.renderbufferStorage(gl.RENDERBUFFER, storageFormat, width, height);
        this.bindRenderbuffer.set(null);
    }

    /** Creates and binds a single-level render texture. Only rgba8unorm targets can be resized in place. */
    createRenderTexture(format: RenderTextureFormat, width: number, height: number, filter: TextureFilter): WebGLTexture {
        const gl = this.gl;
        const textureFilter = glTextureFilter(gl, filter);

        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, textureFilter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, textureFilter);
        if (format === 'rgba8unorm') {
            this.resizeBoundRenderTexture(width, height);
        } else {
            gl.texStorage2D(gl.TEXTURE_2D, 1, glRenderFormat(gl, format), width, height);
        }

        return texture;
    }

    /**
     * Creates a renderbuffer with up to `maxSamples` samples to each pixel, or returns `null` where the
     * device cannot draw to `format` with more than one.
     */
    createMultisampledRenderbuffer(format: RenderTextureFormat, width: number, height: number, maxSamples: number): WebGLRenderbuffer | null {
        const gl = this.gl;
        const internalFormat = glRenderFormat(gl, format);
        const supported: Int32Array = gl.getInternalformatParameter(gl.RENDERBUFFER, internalFormat, gl.SAMPLES);
        const samples = Math.max(0, ...Array.from(supported ?? []).filter(count => count <= maxSamples));
        if (samples < 2) return null;

        const renderbuffer = gl.createRenderbuffer();
        this.bindRenderbuffer.set(renderbuffer);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, internalFormat, width, height);
        this.bindRenderbuffer.set(null);
        return renderbuffer;
    }

    resizeBoundRenderTexture(width: number, height: number): void {
        const gl = this.gl;
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }

    /** Terrain supplies the tile texture. Layer compositing uses the framebuffer's own color texture. */
    bindOffscreenTarget(fbo: WebGL2Framebuffer | null, {width, height, colorTexture, sampledThisFrame}: {
        width: number;
        height: number;
        colorTexture?: WebGL2Texture;
        sampledThisFrame?: boolean;
    }): WebGL2Framebuffer {
        // On Intel Gen12 with Mesa 24.3 to 25.3.1, clearing in the same batch as a draw that sampled
        // the texture can leave pixels from the previous layer (#9003).
        if (sampledThisFrame) this.gl.flush();

        if (!fbo) {
            fbo = this.createFramebuffer(width, height, true, true);
            if (!colorTexture) fbo.createColorAttachment('rgba8unorm', 'nearest');
            fbo.depthAttachment.set(this.createRenderbuffer(this.gl.DEPTH_STENCIL, width, height));
        } else if (fbo.width !== width || fbo.height !== height) {
            fbo.resizeOffscreenTarget(width, height);
        }

        if (colorTexture) fbo.colorAttachment.set(colorTexture.texture);
        this.bindFramebuffer.set(fbo.framebuffer);
        return fbo;
    }

    /** Copies the framebuffer region into a reusable texture and leaves it bound for sampling. */
    bindFramebufferCopy([x, y, width, height]: ViewportType): void {
        const gl = this.gl;
        const copy = this.framebufferCopy;
        if (!copy) {
            const texture = this.createRenderTexture('rgba8unorm', width, height, 'nearest');
            this.framebufferCopy = {texture, width, height};
        } else {
            gl.bindTexture(gl.TEXTURE_2D, copy.texture);
            if (copy.width < width || copy.height < height) {
                copy.width = Math.max(copy.width, width);
                copy.height = Math.max(copy.height, height);
                this.resizeBoundRenderTexture(copy.width, copy.height);
            }
        }
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, x, y, width, height);
    }

    setScissor(bounds: ViewportType | null): void {
        const gl = this.gl;
        if (!bounds) {
            gl.disable(gl.SCISSOR_TEST);
            return;
        }
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(...bounds);
    }

    createFramebuffer(width: number, height: number, hasDepth: boolean, hasStencil: boolean): WebGL2Framebuffer {
        return new WebGL2Framebuffer(this, width, height, hasDepth, hasStencil);
    }

    clear({
        color,
        depth,
        stencil
    }: ClearArgs): void {
        const gl = this.gl;
        let mask = 0;

        if (color) {
            mask |= gl.COLOR_BUFFER_BIT;
            this.clearColor.set(color);
            this.colorMask.set([true, true, true, true]);
        }

        if (typeof depth !== 'undefined') {
            mask |= gl.DEPTH_BUFFER_BIT;

            // Workaround for platforms where clearDepth doesn't seem to work
            // without resetting the depthRange. See https://github.com/mapbox/mapbox-gl-js/issues/3437
            this.depthRange.set([0, 1]);

            this.clearDepth.set(depth);
            this.depthMask.set(true);
        }

        if (typeof stencil !== 'undefined') {
            mask |= gl.STENCIL_BUFFER_BIT;
            this.clearStencil.set(stencil);
            this.stencilMask.set(0xFF);
        }

        gl.clear(mask);
    }

    setCullFace(cullFaceMode: Readonly<CullFaceMode>): void {
        if (cullFaceMode.enable === false) {
            this.cullFace.set(false);
        } else {
            this.cullFace.set(true);
            this.cullFaceSide.set(cullFaceMode.mode);
            this.frontFace.set(cullFaceMode.frontFace);
        }
    }

    setDepthMode(depthMode: Readonly<DepthMode>): void {
        if (depthMode.func === this.gl.ALWAYS && !depthMode.mask) {
            this.depthTest.set(false);
        } else {
            this.depthTest.set(true);
            this.depthFunc.set(depthMode.func);
            this.depthMask.set(depthMode.mask);
            this.depthRange.set(depthMode.range);
        }
    }

    setStencilMode(stencilMode: Readonly<StencilMode>): void {
        if (stencilMode.test.func === this.gl.ALWAYS && !stencilMode.mask) {
            this.stencilTest.set(false);
        } else {
            this.stencilTest.set(true);
            this.stencilMask.set(stencilMode.mask);
            this.stencilOp.set([stencilMode.fail, stencilMode.depthFail, stencilMode.pass]);
            this.stencilFunc.set({
                func: stencilMode.test.func,
                ref: stencilMode.ref,
                mask: stencilMode.test.mask
            });
        }
    }

    setColorMode(colorMode: Readonly<ColorMode>): void {
        if (deepEqual(colorMode.blendFunction, ColorMode.Replace)) {
            this.blend.set(false);
        } else {
            this.blend.set(true);
            this.blendFunc.set(colorMode.blendFunction);
            this.blendColor.set(colorMode.blendColor);
        }

        this.colorMask.set(colorMode.mask);
    }

    createVertexArray(): WebGLVertexArrayObject | undefined {
        return this.gl.createVertexArray();
    }

    deleteVertexArray(x: WebGLVertexArrayObject | undefined): void {
        this.gl.deleteVertexArray(x);
    }

    unbindVAO(): void {
        // Unbinding the VAO prevents other things (custom layers, new buffer creation) from
        // unintentionally changing the state of the last VAO used.
        this.bindVertexArray.set(null);
    }
}
