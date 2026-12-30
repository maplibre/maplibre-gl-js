import {
    Uniform1i,
    Uniform1f,
    Uniform2f,
    UniformMatrix4f
} from '../uniform_binding.ts';

import type {WebGL2Context} from '../../webgl/context.ts';
import type {Uniforms, UniformLocations} from '../uniform_binding.ts';
import type {HeatmapPointUniformValues, HeatmapTextureUniformValues, HeatmapLineUniformValues, HeatmapFillUniformValues, HeatmapBlurUniformValues, HeatmapScaleUniformValues, HeatmapAreaUniformValues} from '../../render/uniform_values/heatmap_uniform_values.ts';

export type HeatmapPointUniformsType = Uniforms<HeatmapPointUniformValues>;
export type HeatmapTextureUniformsType = Uniforms<HeatmapTextureUniformValues>;
export type HeatmapLineUniformsType = Uniforms<HeatmapLineUniformValues>;
export type HeatmapFillUniformsType = Uniforms<HeatmapFillUniformValues>;
export type HeatmapBlurUniformsType = Uniforms<HeatmapBlurUniformValues>;
export type HeatmapScaleUniformsType = Uniforms<HeatmapScaleUniformValues>;
export type HeatmapAreaUniformsType = Uniforms<HeatmapAreaUniformValues>;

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

export {
    heatmapPointUniforms,
    heatmapTextureUniforms,
    heatmapLineUniforms,
    heatmapFillUniforms,
    heatmapBlurUniforms,
    heatmapAreaUniforms,
    heatmapScaleUniforms
};
