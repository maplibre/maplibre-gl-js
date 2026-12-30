import type {RasterStyleLayer} from '../../style/style_layer/raster_style_layer.ts';
import type Point from '@mapbox/point-geometry';
import type {vec2, vec3, vec4} from 'gl-matrix';

/**
 * How the image of a raster tile or image source is warped onto its corner coordinates: the two
 * perspective terms of the projective mapping from the unit square onto them, followed by how far
 * that mapping is blended towards the bilinear one.
 */
export type RasterImageWarp = [number, number, number];

/** The bilinear warp, which is also the affine one that a rectangle or a parallelogram needs. */
export const bilinearImageWarp: RasterImageWarp = [0, 0, 1];

export type RasterUniformValues = {
    'u_tl_parent': vec2;
    'u_scale_parent': number;
    'u_buffer_scale': number;
    'u_image_warp': vec3;
    'u_fade_t': number;
    'u_opacity': number;
    'u_image0': number;
    'u_image1': number;
    'u_brightness_low': number;
    'u_brightness_high': number;
    'u_saturation_factor': number;
    'u_contrast_factor': number;
    'u_spin_weights': vec3;
    'u_coords_top': vec4;
    'u_coords_bottom': vec4;
};

const rasterUniformValues = (
    parentTL: [number, number],
    parentScaleBy: number,
    fade: {
        mix: number;
        opacity: number;
    },
    layer: RasterStyleLayer,
    cornerCoords: Point[],
    imageWarp: RasterImageWarp,
): RasterUniformValues => ({
    'u_tl_parent': parentTL,
    'u_scale_parent': parentScaleBy,
    // If u_buffer_scale is ever something else than a constant 1,
    // the north/south pole handling in the vertex shader might need modification
    // so that the texture coordinares for poles always lie beyond the edge of the texture.
    // Right now the coordinates are placed right at the texture border.
    'u_buffer_scale': 1,
    'u_image_warp': imageWarp,
    'u_fade_t': fade.mix,
    'u_opacity': fade.opacity * layer.paint.get('raster-opacity'),
    'u_image0': 0,
    'u_image1': 1,
    'u_brightness_low': layer.paint.get('raster-brightness-min'),
    'u_brightness_high': layer.paint.get('raster-brightness-max'),
    'u_saturation_factor': saturationFactor(layer.paint.get('raster-saturation')),
    'u_contrast_factor': contrastFactor(layer.paint.get('raster-contrast')),
    'u_spin_weights': spinWeights(layer.paint.get('raster-hue-rotate')),
    'u_coords_top': [cornerCoords[0].x, cornerCoords[0].y, cornerCoords[1].x, cornerCoords[1].y],
    'u_coords_bottom': [cornerCoords[3].x, cornerCoords[3].y, cornerCoords[2].x, cornerCoords[2].y]
});

function spinWeights(angle) {
    angle *= Math.PI / 180;
    const s = Math.sin(angle);
    const c = Math.cos(angle);
    return [
        (2 * c + 1) / 3,
        (-Math.sqrt(3) * s - c + 1) / 3,
        (Math.sqrt(3) * s - c + 1) / 3
    ];
}

function contrastFactor(contrast) {
    return contrast > 0 ?
        1 / (1 - contrast) :
        1 + contrast;
}

function saturationFactor(saturation) {
    return saturation > 0 ?
        1 - 1 / (1.001 - saturation) :
        -saturation;
}

export {rasterUniformValues};
