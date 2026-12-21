import {mat4} from 'gl-matrix';
import {
    Uniform1i,
    Uniform1f,
    Uniform2f,
    UniformMatrix4f
} from '../uniform_binding.ts';
import {pixelsToTileUnits} from '../../source/pixels_to_tile_units.ts';
import {EXTENT} from '../../data/extent.ts';

import type {WebGL2Context} from '../../webgl/context.ts';
import type {Tile} from '../../tile/tile.ts';
import type {UniformValues, UniformLocations} from '../uniform_binding.ts';
import type {Painter} from '../../render/painter.ts';
import type {HeatmapStyleLayer} from '../../style/style_layer/heatmap_style_layer.ts';

export type HeatmapPointUniformsType = {
    'u_extrude_scale': Uniform1f;
    'u_intensity': Uniform1f;
    'u_globe_extrude_scale': Uniform1f;
};

export type HeatmapTextureUniformsType = {
    'u_matrix': UniformMatrix4f;
    'u_image': Uniform1i;
    'u_color_ramp': Uniform1i;
    'u_opacity': Uniform1f;
};

export type HeatmapLineUniformsType = {
    'u_extrude_scale': Uniform1f;
    'u_intensity': Uniform1f;
};

export type HeatmapFillUniformsType = {
    'u_intensity': Uniform1f;
    'u_level': Uniform1f;
    'u_levels_per_doubling': Uniform1f;
    'u_radius_range': Uniform2f;
    'u_screen_share': Uniform2f;
};

export type HeatmapBlurUniformsType = {
    'u_image': Uniform1i;
    'u_scale': Uniform1i;
    'u_step': Uniform2f;
    'u_sigma': Uniform1f;
    'u_axis': Uniform2f;
    'u_image_share': Uniform2f;
    'u_screen_share': Uniform2f;
};

export type HeatmapScaleUniformsType = {
    'u_tile_units_per_pixel': Uniform1f;
    'u_texel_size': Uniform1f;
    'u_texture_size': Uniform2f;
};

export type HeatmapAreaUniformsType = {
    'u_image': Uniform1i;
    'u_ratio': Uniform2f;
};

const heatmapPointUniforms = (context: WebGL2Context, locations: UniformLocations): HeatmapPointUniformsType => ({
    'u_extrude_scale': new Uniform1f(context, locations.u_extrude_scale),
    'u_intensity': new Uniform1f(context, locations.u_intensity),
    'u_globe_extrude_scale': new Uniform1f(context, locations.u_globe_extrude_scale)
});

const heatmapTextureUniforms = (context: WebGL2Context, locations: UniformLocations): HeatmapTextureUniformsType => ({
    'u_matrix': new UniformMatrix4f(context, locations.u_matrix),
    'u_image': new Uniform1i(context, locations.u_image),
    'u_color_ramp': new Uniform1i(context, locations.u_color_ramp),
    'u_opacity': new Uniform1f(context, locations.u_opacity)
});

const heatmapLineUniforms = (context: WebGL2Context, locations: UniformLocations): HeatmapLineUniformsType => ({
    'u_extrude_scale': new Uniform1f(context, locations.u_extrude_scale),
    'u_intensity': new Uniform1f(context, locations.u_intensity)
});

const heatmapFillUniforms = (context: WebGL2Context, locations: UniformLocations): HeatmapFillUniformsType => ({
    'u_intensity': new Uniform1f(context, locations.u_intensity),
    'u_level': new Uniform1f(context, locations.u_level),
    'u_levels_per_doubling': new Uniform1f(context, locations.u_levels_per_doubling),
    'u_radius_range': new Uniform2f(context, locations.u_radius_range),
    'u_screen_share': new Uniform2f(context, locations.u_screen_share)
});

const heatmapBlurUniforms = (context: WebGL2Context, locations: UniformLocations): HeatmapBlurUniformsType => ({
    'u_image': new Uniform1i(context, locations.u_image),
    'u_scale': new Uniform1i(context, locations.u_scale),
    'u_step': new Uniform2f(context, locations.u_step),
    'u_sigma': new Uniform1f(context, locations.u_sigma),
    'u_axis': new Uniform2f(context, locations.u_axis),
    'u_image_share': new Uniform2f(context, locations.u_image_share),
    'u_screen_share': new Uniform2f(context, locations.u_screen_share)
});

const heatmapScaleUniforms = (context: WebGL2Context, locations: UniformLocations): HeatmapScaleUniformsType => ({
    'u_tile_units_per_pixel': new Uniform1f(context, locations.u_tile_units_per_pixel),
    'u_texel_size': new Uniform1f(context, locations.u_texel_size),
    'u_texture_size': new Uniform2f(context, locations.u_texture_size)
});

const heatmapAreaUniforms = (context: WebGL2Context, locations: UniformLocations): HeatmapAreaUniformsType => ({
    'u_image': new Uniform1i(context, locations.u_image),
    'u_ratio': new Uniform2f(context, locations.u_ratio)
});

const heatmapPointUniformValues = (tile: Tile, zoom: number, intensity: number, radiusCorrectionFactor: number): UniformValues<HeatmapPointUniformsType> => {
    const pixelRatio = pixelsToTileUnits(tile, 1, zoom);
    // See comment in circle_program.ts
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
): UniformValues<HeatmapTextureUniformsType> => {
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
const heatmapLineUniformValues = (extrudeScale: number, intensity: number): UniformValues<HeatmapLineUniformsType> => ({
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
const heatmapFillUniformValues = (intensity: number, level: number, levelsPerDoubling: number, radiusRange: [number, number], screenShare: [number, number]): UniformValues<HeatmapFillUniformsType> => ({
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
const heatmapBlurUniformValues = (textureUnit: number, scaleUnit: number, step: [number, number], sigma: number, axis: [number, number], imageShare: [number, number], screenShare: [number, number]): UniformValues<HeatmapBlurUniformsType> => ({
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
const heatmapScaleUniformValues = (tileUnitsPerPixel: number, texelSize: number, textureSize: [number, number]): UniformValues<HeatmapScaleUniformsType> => ({
    'u_tile_units_per_pixel': tileUnitsPerPixel,
    'u_texel_size': texelSize,
    'u_texture_size': textureSize
});

/**
 * Returns the uniforms of averaging a texture down to a coarser one: `ratio` is how many texels of
 * the source each texel of the destination spans, across and down.
 */
const heatmapAreaUniformValues = (textureUnit: number, ratio: [number, number]): UniformValues<HeatmapAreaUniformsType> => ({
    'u_image': textureUnit,
    'u_ratio': ratio
});

export {
    heatmapPointUniforms,
    heatmapTextureUniforms,
    heatmapLineUniforms,
    heatmapFillUniforms,
    heatmapBlurUniforms,
    heatmapAreaUniforms,
    heatmapScaleUniforms,
    heatmapPointUniformValues,
    heatmapTextureUniformValues,
    heatmapLineUniformValues,
    heatmapFillUniformValues,
    heatmapBlurUniformValues,
    heatmapAreaUniformValues,
    heatmapScaleUniformValues
};
