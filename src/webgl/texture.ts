import {premultiplyAlpha} from '../util/image.ts';

import type {WebGL2Context} from './context.ts';
import type {Size} from '../util/image.ts';
import type {TextureFilter, TextureFormat, TextureMinification, TextureMipmapFilter, TextureWrap} from '../render/texture_settings.ts';
import type {Texture} from '../render/context.ts';

type DataTextureImage = Size & {
    data: Uint8Array | null;
};

export type TextureImage = TexImageSource | DataTextureImage;

export type TextureOptions = {
    premultiply?: boolean;
    useMipmap?: boolean;
};

function hasDataProperty(image: TextureImage): image is DataTextureImage {
    return 'data' in image;
}

export function glTextureFilter(gl: WebGL2RenderingContext, filter: TextureFilter, mipmapFilter: TextureMipmapFilter = 'none'): number {
    switch (mipmapFilter) {
        case 'none': return filter === 'linear' ? gl.LINEAR : gl.NEAREST;
        case 'nearest': return filter === 'linear' ? gl.LINEAR_MIPMAP_NEAREST : gl.NEAREST_MIPMAP_NEAREST;
        case 'linear': return filter === 'linear' ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_LINEAR;
    }
}

function glTextureWrap(gl: WebGL2RenderingContext, wrap: TextureWrap): number {
    switch (wrap) {
        case 'clamp-to-edge': return gl.CLAMP_TO_EDGE;
        case 'repeat': return gl.REPEAT;
        case 'mirror-repeat': return gl.MIRRORED_REPEAT;
    }
}

/** `video.width` and `video.height` can be zero during playback. */
function textureImageSize(image: TextureImage): Size {
    if ('videoWidth' in image) return {width: image.videoWidth, height: image.videoHeight};
    if ('displayWidth' in image) return {width: image.displayWidth, height: image.displayHeight};
    return image;
}

/**
 * @internal
 * A `WebGL2Texture` GL related object
 */
export class WebGL2Texture implements Texture {
    context: WebGL2Context;
    size: [number, number];
    texture: WebGLTexture;
    format: WebGLRenderingContextBase['RGBA'] | WebGLRenderingContextBase['ALPHA'];
    magFilter: TextureFilter;
    minFilter: TextureFilter;
    mipmapFilter: TextureMipmapFilter;
    wrap: TextureWrap;
    useMipmap: boolean;

    /** Tracks the original handle to detect corruption after context loss (#2811) */
    private _ownedHandle: WebGLTexture;
    private _anisotropicFiltering: boolean = false;

    constructor(context: WebGL2Context, image: TextureImage, format: TextureFormat, options?: TextureOptions | null) {
        this.context = context;
        this.format = format === 'rgba' ? context.gl.RGBA : context.gl.ALPHA;
        this.texture = context.gl.createTexture();
        this._ownedHandle = this.texture;
        this.update(image, options);
    }

    update(image: TextureImage, options?: TextureOptions | null, position?: {
        x: number;
        y: number;
    }): void {
        const {width, height} = textureImageSize(image);
        const resize = (this.size?.[0] !== width || this.size[1] !== height) && !position;
        const {context} = this;
        const {gl} = context;

        this.useMipmap = Boolean(options?.useMipmap);

        if (resize && this.size && this.format === gl.RGBA) {
            gl.deleteTexture(this.texture);
            this.texture = gl.createTexture();
            this._ownedHandle = this.texture;
            // A fresh handle is back on GL's defaults, so bind() has to re-apply these.
            this.magFilter = undefined;
            this.minFilter = undefined;
            this.mipmapFilter = undefined;
            this.wrap = undefined;
            this._anisotropicFiltering = false;
        }

        gl.bindTexture(gl.TEXTURE_2D, this.texture);

        context.pixelStoreUnpackFlipY.set(false);
        context.pixelStoreUnpack.set(1);

        const wantPremultiply = this.format === gl.RGBA && (options?.premultiply !== false);

        if (resize) {
            this.size = [width, height];

            if (this.format === gl.RGBA && width > 0 && height > 0) {
                const mipLevels = this.useMipmap ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1;
                gl.texStorage2D(gl.TEXTURE_2D, mipLevels, gl.RGBA8, width, height);

                if (hasDataProperty(image)) {
                    // #2030: raw data is premultiplied in JS
                    context.pixelStoreUnpackPremultiplyAlpha.set(false);
                    let {data} = image;
                    if (wantPremultiply && data) data = premultiplyAlpha(data);
                    if (data) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
                } else {
                    context.pixelStoreUnpackPremultiplyAlpha.set(wantPremultiply);
                    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
                }
            } else {
                if (hasDataProperty(image)) {
                    // #2030: raw data is premultiplied in JS
                    context.pixelStoreUnpackPremultiplyAlpha.set(false);
                    this._uploadRawData(image, wantPremultiply, width, height, gl);
                } else {
                    context.pixelStoreUnpackPremultiplyAlpha.set(wantPremultiply);
                    this._uploadDomImage(image, gl);
                }
            }
        } else {
            const {x, y} = position || {x: 0, y: 0};
            if (hasDataProperty(image)) {
                context.pixelStoreUnpackPremultiplyAlpha.set(false);
                this._updateRawData(image, wantPremultiply, x, y, width, height, gl);
            } else {
                context.pixelStoreUnpackPremultiplyAlpha.set(wantPremultiply);
                this._updateDomImage(image, x, y, gl);
            }
        }

        if (this.useMipmap && !(hasDataProperty(image) && image.data === null)) {
            gl.generateMipmap(gl.TEXTURE_2D);
        }

        context.pixelStoreUnpackFlipY.setDefault();
        context.pixelStoreUnpack.setDefault();
        context.pixelStoreUnpackPremultiplyAlpha.setDefault();
    }

    private _uploadDomImage(image: TexImageSource, gl: WebGL2RenderingContext) {
        gl.texImage2D(gl.TEXTURE_2D, 0, this.format, this.format, gl.UNSIGNED_BYTE, image);
    }

    private _uploadRawData(image: DataTextureImage, wantPremultiply: boolean, width: number, height: number, gl: WebGL2RenderingContext) {
        let {data} = image;
        if (wantPremultiply && data) data = premultiplyAlpha(data);
        gl.texImage2D(gl.TEXTURE_2D, 0, this.format, width, height, 0, this.format, gl.UNSIGNED_BYTE, data);
    }

    private _updateDomImage(image: TexImageSource, x: number, y: number, gl: WebGL2RenderingContext) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, this.format, gl.UNSIGNED_BYTE, image);
    }

    private _updateRawData(image: DataTextureImage, wantPremultiply: boolean, x: number, y: number, width: number, height: number, gl: WebGL2RenderingContext) {
        let {data} = image;
        if (wantPremultiply && data) data = premultiplyAlpha(data);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height, this.format, gl.UNSIGNED_BYTE, data);
    }

    bind(magFilter: TextureFilter, wrap: TextureWrap, minification?: TextureMinification): void {
        const {context} = this;
        const {gl} = context;

        if (this.texture !== this._ownedHandle) {
            this.texture = this._ownedHandle;
        }

        gl.bindTexture(gl.TEXTURE_2D, this.texture);

        const minFilter = minification?.minFilter ?? magFilter;
        const mipmapFilter = this.useMipmap ? minification?.mipmapFilter ?? 'none' : 'none';

        if (magFilter !== this.magFilter) {
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, glTextureFilter(gl, magFilter));
            this.magFilter = magFilter;
        }

        if (minFilter !== this.minFilter || mipmapFilter !== this.mipmapFilter) {
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, glTextureFilter(gl, minFilter, mipmapFilter));
            this.minFilter = minFilter;
            this.mipmapFilter = mipmapFilter;
        }

        if (wrap !== this.wrap) {
            const mode = glTextureWrap(gl, wrap);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, mode);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, mode);
            this.wrap = wrap;
        }
    }

    /** Requires this texture to be bound. It has no effect on a texture without mipmaps. */
    setAnisotropicFiltering(enabled: boolean): void {
        const {gl, extTextureFilterAnisotropic, extTextureFilterAnisotropicMax} = this.context;
        if (!extTextureFilterAnisotropic || !this.useMipmap || enabled === this._anisotropicFiltering) return;
        gl.texParameterf(gl.TEXTURE_2D, extTextureFilterAnisotropic.TEXTURE_MAX_ANISOTROPY_EXT, enabled ? extTextureFilterAnisotropicMax : 1);
        this._anisotropicFiltering = enabled;
    }

    /**
     * Builds the mip chain after the texture was drawn into as a framebuffer attachment.
     * An allocation without pixels (`data: null`) gets no chain from `update`, so a render target is built once, here, after the draw.
     */
    generateMipmap(): void {
        if (!this.useMipmap) return;
        const {gl} = this.context;
        gl.bindTexture(gl.TEXTURE_2D, this.texture);
        gl.generateMipmap(gl.TEXTURE_2D);
    }

    destroy(): void {
        const {gl} = this.context;
        gl.deleteTexture(this.texture);
        this.texture = null;
        this._ownedHandle = null;
    }
}
