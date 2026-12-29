import type {LineIndexArray, LineStripIndexArray, TriangleIndexArray} from '../data/index_array_type.ts';
import type {ProgramConfiguration} from '../data/program_configuration.ts';
import type {SegmentVector} from '../data/segment.ts';
import type {ProjectionData} from '../geo/projection/projection_data.ts';
import type {TypedStyleLayer} from '../style/style_layer/typed_style_layer.ts';
import type {StructArray, StructArrayMember} from '../util/struct_array.ts';
import type {ColorMode} from '../gfx/color_mode.ts';
import type {CullFaceMode} from '../gfx/cull_face_mode.ts';
import type {DepthMode} from '../gfx/depth_mode.ts';
import type {StencilMode} from '../gfx/stencil_mode.ts';
import type {BlendEquationType, DrawMode, ViewportType} from '../gfx/types.ts';
import type {ProjectionShaderVariant} from './frame_render_context.ts';
import type {TerrainData} from './terrain.ts';
import type {RenderTextureFormat, TextureFilter, TextureFormat, TextureImage, TextureMinification, TextureOptions, TextureWrap} from './texture_settings.ts';
import type {Color} from '@maplibre/maplibre-gl-style-spec';
import type {mat4, vec2, vec3, vec4} from 'gl-matrix';

/** The WebGL constants the shared code describes its draws with. */
export type GLConstant =
    'LINES' | 'LINE_STRIP' | 'TRIANGLES' |
    'ONE' | 'ONE_MINUS_SRC_ALPHA' | 'CONSTANT_COLOR' | 'FUNC_ADD' |
    'LESS' | 'EQUAL' | 'LEQUAL' | 'GREATER' | 'NOTEQUAL' | 'GEQUAL' | 'ALWAYS' |
    'KEEP' | 'REPLACE' |
    'TEXTURE0' | 'TEXTURE1' | 'TEXTURE4' |
    'DEPTH_COMPONENT16';

/** A piece of a backend's state, such as the viewport. */
export interface ContextValue<T> {
    get(): T;
    set(value: T): void;
}

/** @internal */
export interface VertexBuffer {
    /** The handle the backend knows the buffer by, which is gone once the buffer is destroyed. */
    buffer: WebGLBuffer;
    itemSize: number;
    updateData(array: StructArray): void;
    destroy(): void;
}

/** @internal */
export interface IndexBuffer {
    updateData(array: StructArray): void;
    destroy(): void;
}

/** @internal */
export interface Texture {
    size: [number, number];
    /** The handle the backend knows the texture by. */
    texture: WebGLTexture;
    update(image: TextureImage, options?: TextureOptions | null, position?: {x: number; y: number}): void;
    bind(magFilter: TextureFilter, wrap: TextureWrap, minification?: TextureMinification): void;
    setAnisotropicFiltering(enabled: boolean): void;
    generateMipmap(): void;
    destroy(): void;
}

/** @internal */
export interface Framebuffer {
    width: number;
    height: number;
    /** The handle {@link Context.bindFramebuffer} takes. */
    framebuffer: WebGLFramebuffer;
    colorAttachment: ContextValue<WebGLTexture | null>;
    depthAttachment: ContextValue<WebGLRenderbuffer>;
    createColorAttachment(format: RenderTextureFormat, filter: TextureFilter): void;
    createMultisampledColorAttachment(format: RenderTextureFormat, filter: TextureFilter, maxSamples: number): void;
    bindMultisampled(): void;
    resolveMultisampled(): void;
    bindColorTexture(): void;
    destroy(): void;
}

/**
 * @internal
 * What the rendering code shared by the backends uses of a backend's context. The shared code takes this type, so using
 * anything a backend doesn't have to provide is a type error. The WebGL2 backend implements it with `WebGL2Context`.
 */
export interface Context {
    gl: Pick<WebGL2RenderingContext, GLConstant | 'drawingBufferWidth' | 'drawingBufferHeight' | 'isContextLost'>;
    maxTextureSize: number;
    activeTexture: Pick<ContextValue<number>, 'set'>;
    viewport: ContextValue<ViewportType>;
    bindFramebuffer: ContextValue<WebGLFramebuffer | null>;
    cullFace: Pick<ContextValue<boolean>, 'set'>;
    blendEquation: Pick<ContextValue<BlendEquationType>, 'set'>;
    pixelStoreUnpackPremultiplyAlpha: Pick<ContextValue<boolean>, 'set'>;
    /** The program drawn with last. */
    program: Pick<ContextValue<WebGLProgram>, 'get'>;
    /** The values every shader reads, written at the offsets of the frame block. */
    frameUniformBuffer: {pending: Float32Array; context: Pick<Context, 'gl'>; upload(): void};
    createVertexBuffer(array: StructArray, attributes: readonly StructArrayMember[], dynamicDraw?: boolean): VertexBuffer;
    createIndexBuffer(array: TriangleIndexArray | LineIndexArray | LineStripIndexArray, dynamicDraw?: boolean): IndexBuffer;
    createTexture(image: TextureImage, format: TextureFormat, options?: TextureOptions | null): Texture;
    createFramebuffer(width: number, height: number, hasDepth: boolean, hasStencil: boolean): Framebuffer;
    createRenderbuffer(storageFormat: number, width: number, height: number): WebGLRenderbuffer;
    createProgram(variant: ProgramVariant): Program;
    bindOffscreenTarget(fbo: Framebuffer | null, options: {
        width: number;
        height: number;
        colorTexture?: Texture;
        sampledThisFrame?: boolean;
    }): Framebuffer;
    bindFramebufferCopy(region: ViewportType): void;
    setColorMode(colorMode: Readonly<ColorMode>): void;
    setDepthMode(depthMode: Readonly<DepthMode>): void;
    setScissor(bounds: ViewportType | null): void;
    clear(values: {color?: Color; depth?: number; stencil?: number}): void;
    setDefault(): void;
    setDirty(): void;
    /** Called at the start of every frame, so the backend can reuse what the last frame drew with. */
    beginFrame(): void;
    /** Gives the GPU back once the map is removed. */
    loseContext(): void;
    destroy(): void;
}

/** A value the shared code gives to a uniform. */
export type UniformValue = number | number[] | vec2 | vec3 | vec4 | mat4 | Color | Color[];

/** Which shader to draw with, and what it is compiled for. */
export type ProgramVariant = {
    name: string;
    programConfiguration?: ProgramConfiguration | null;
    projectionShaderVariant: ProjectionShaderVariant;
    showOverdrawInspector: boolean;
    useTerrain: boolean;
    defines: string[];
};

/** @internal */
export interface Program {
    /** What {@link Context.program} holds while the program is bound. */
    program: WebGLProgram;
    draw(context: Context,
        drawMode: DrawMode,
        depthMode: Readonly<DepthMode>,
        stencilMode: Readonly<StencilMode>,
        colorMode: Readonly<ColorMode>,
        cullFaceMode: Readonly<CullFaceMode>,
        uniformValues: Record<string, UniformValue> | null,
        terrain: TerrainData | null,
        projectionData: ProjectionData | null,
        layerID: string,
        layoutVertexBuffer: VertexBuffer,
        indexBuffer: IndexBuffer,
        segments: SegmentVector,
        currentProperties?: TypedStyleLayer['paint'],
        zoom?: number | null,
        configuration?: ProgramConfiguration | null,
        dynamicLayoutBuffer?: VertexBuffer | null,
        dynamicLayoutBuffer2?: VertexBuffer | null,
        dynamicLayoutBuffer3?: VertexBuffer | null): void;
    destroy(): void;
}
