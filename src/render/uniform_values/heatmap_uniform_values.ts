import {mat4} from 'gl-matrix';
import {pixelsToTileUnits} from '../../source/pixels_to_tile_units.ts';
import {EXTENT} from '../../data/extent.ts';

import type {Tile} from '../../tile/tile.ts';
import type {Painter} from '../painter.ts';
import type {HeatmapStyleLayer} from '../../style/style_layer/heatmap_style_layer.ts';
import type {vec2} from 'gl-matrix';

export type HeatmapPointUniformValues = {
    'u_extrude_scale': number;
    'u_intensity': number;
    'u_globe_extrude_scale': number;
};

export type HeatmapTextureUniformValues = {
    'u_matrix': mat4;
    'u_image': number;
    'u_color_ramp': number;
    'u_opacity': number;
};

export type HeatmapLineUniformValues = {
    'u_extrude_scale': number;
    'u_intensity': number;
};

export type HeatmapFillUniformValues = {
    'u_intensity': number;
    'u_level': number;
    'u_levels_per_doubling': number;
    'u_radius_range': vec2;
    'u_screen_share': vec2;
};

export type HeatmapBlurUniformValues = {
    'u_image': number;
    'u_scale': number;
    'u_step': vec2;
    'u_sigma': number;
    'u_axis': vec2;
    'u_image_share': vec2;
    'u_screen_share': vec2;
};

export type HeatmapScaleUniformValues = {
    'u_tile_units_per_pixel': number;
    'u_texel_size': number;
    'u_texture_size': vec2;
};

export type HeatmapAreaUniformValues = {
    'u_image': number;
    'u_ratio': vec2;
};

const heatmapPointUniformValues = (tile: Tile, zoom: number, intensity: number, radiusCorrectionFactor: number): HeatmapPointUniformValues => {
    const pixelRatio = pixelsToTileUnits(tile, 1, zoom);
    // See comment in circle_uniform_values.ts
    const globeExtrudeScale = pixelRatio / (EXTENT * Math.pow(2, tile.tileID.overscaledZ)) * 2.0 * Math.PI * radiusCorrectionFactor;
    return {
        'u_extrude_scale': pixelsToTileUnits(tile, 1, zoom),
        'u_intensity': intensity,
        'u_globe_extrude_scale': globeExtrudeScale
    };
};

const heatmapTextureUniformValues = (
    painter: Painter,
    layer: HeatmapStyleLayer,
    textureUnit: number,
    colorRampUnit: number
): HeatmapTextureUniformValues => {
    const matrix = mat4.create();
    mat4.ortho(matrix, 0, painter.width, painter.height, 0, 0, 1);

    return {
        'u_matrix': matrix,
        'u_image': textureUnit,
        'u_color_ramp': colorRampUnit,
        'u_opacity': layer.paint.get('heatmap-opacity')
    };
};

/**
 * Returns the uniforms of a line's kernel. `extrudeScale` converts pixels to tile units, including
 * any correction the projection needs at the tile, so that lines and points share one kernel size.
 */
const heatmapLineUniformValues = (extrudeScale: number, intensity: number): HeatmapLineUniformValues => ({
    'u_extrude_scale': extrudeScale,
    'u_intensity': intensity
});

/**
 * Returns the uniforms of the polygon coverage drawn for the blur at `level`. Radii are measured in
 * levels, `levelsPerDoubling` to each doubling of the radius, and each polygon is drawn with the
 * share of its weight that falls to `level`: all of it at its own level, falling linearly to none
 * one level away, so that the shares of the two levels around a radius add up to the whole.
 *
 * A polygon's radius is held within `radiusRange`, the radii of the first and last levels drawn,
 * so that a radius outside them is drawn at the nearer one rather than not at all. `screenShare` is
 * the part of the texture's width and height that the screen takes up, in its middle.
 */
const heatmapFillUniformValues = (intensity: number, level: number, levelsPerDoubling: number, radiusRange: [number, number], screenShare: [number, number]): HeatmapFillUniformValues => ({
    'u_intensity': intensity,
    'u_level': level,
    'u_levels_per_doubling': levelsPerDoubling,
    'u_radius_range': radiusRange,
    'u_screen_share': screenShare
});

/**
 * Returns the uniforms of one direction of the blur: `step` is one texel of the source texture in
 * the blur's direction, in texture coordinates, and `sigma` the kernel's spread in those texels
 * where a pixel of ground spans a pixel of screen. At each pixel the spread is scaled by the ground
 * scale that the texture on `scaleUnit` holds there along `axis`, `[1, 0]` across the screen and
 * `[0, 1]` down it; `[0, 0]` copies the source without blurring it.
 *
 * What is drawn covers the middle `imageShare` of the source's width and height, and the middle
 * `screenShare` of the screen's, which is more than 1 where it takes in a margin around the screen.
 */
const heatmapBlurUniformValues = (textureUnit: number, scaleUnit: number, step: [number, number], sigma: number, axis: [number, number], imageShare: [number, number], screenShare: [number, number]): HeatmapBlurUniformValues => ({
    'u_image': textureUnit,
    'u_scale': scaleUnit,
    'u_step': step,
    'u_sigma': sigma,
    'u_axis': axis,
    'u_image_share': imageShare,
    'u_screen_share': screenShare
});

/**
 * Returns the uniforms of drawing a tile's ground scale: `tileUnitsPerPixel` is how many of its
 * units a pixel of ground is at the camera's zoom, before the globe's scaling by latitude,
 * `texelSize` how many screen pixels, in CSS pixels, a texel of the scale texture spans, and
 * `textureSize` the texture's width and height in texels.
 */
const heatmapScaleUniformValues = (tileUnitsPerPixel: number, texelSize: number, textureSize: [number, number]): HeatmapScaleUniformValues => ({
    'u_tile_units_per_pixel': tileUnitsPerPixel,
    'u_texel_size': texelSize,
    'u_texture_size': textureSize
});

/**
 * Returns the uniforms of averaging a texture down to a coarser one: `ratio` is how many texels of
 * the source each texel of the destination spans, across and down.
 */
const heatmapAreaUniformValues = (textureUnit: number, ratio: [number, number]): HeatmapAreaUniformValues => ({
    'u_image': textureUnit,
    'u_ratio': ratio
});

export {
    heatmapPointUniformValues,
    heatmapTextureUniformValues,
    heatmapLineUniformValues,
    heatmapFillUniformValues,
    heatmapBlurUniformValues,
    heatmapAreaUniformValues,
    heatmapScaleUniformValues
};
