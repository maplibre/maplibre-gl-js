import type {vec2} from 'gl-matrix';

export type LayerCompositeUniformValues = {
    'u_image': number;
    'u_backdrop': number;
    'u_backdrop_offset': vec2;
    'u_opacity': number;
};

export const layerCompositeUniformValues = (
    opacity: number,
    textureUnit: number,
    backdropTextureUnit: number,
    backdropOffset: [number, number]
): LayerCompositeUniformValues => ({
    'u_image': textureUnit,
    'u_backdrop': backdropTextureUnit,
    'u_backdrop_offset': backdropOffset,
    'u_opacity': opacity
});
