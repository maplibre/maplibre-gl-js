import type {Size} from '../util/image.ts';

export type TextureFormat = 'rgba' | 'alpha';
export type RenderTextureFormat = 'rg8unorm' | 'rgba8unorm' | 'r16float' | 'rg16float' | 'rgba16float';
export type TextureFilter = 'linear' | 'nearest';
export type TextureMipmapFilter = TextureFilter | 'none';
export type TextureWrap = 'clamp-to-edge' | 'repeat' | 'mirror-repeat';

export type DataTextureImage = Size & {
    data: Uint8Array | null;
};

export type TextureImage = TexImageSource | DataTextureImage;

export type TextureOptions = {
    premultiply?: boolean;
    useMipmap?: boolean;
};

export type TextureMinification = {
    readonly minFilter: TextureFilter;
    readonly mipmapFilter: TextureMipmapFilter;
};

/** Raster tiles interpolate within the nearest mip level. */
export const RASTER_MINIFICATION: TextureMinification = {minFilter: 'linear', mipmapFilter: 'nearest'};

/** Terrain also interpolates between adjacent mip levels. */
export const TERRAIN_MINIFICATION: TextureMinification = {minFilter: 'linear', mipmapFilter: 'linear'};
