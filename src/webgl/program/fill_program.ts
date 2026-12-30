import {
    Uniform1i,
    Uniform1f,
    Uniform2f,
    Uniform3f,
} from '../uniform_binding.ts';

import type {Uniforms, UniformLocations} from '../uniform_binding.ts';
import type {WebGL2Context} from '../../webgl/context.ts';
import type {FillUniformValues, FillOutlineUniformValues, FillPatternUniformValues, FillOutlinePatternUniformValues} from '../../render/uniform_values/fill_uniform_values.ts';

export type FillUniformsType = Uniforms<FillUniformValues>;
export type FillOutlineUniformsType = Uniforms<FillOutlineUniformValues>;
export type FillPatternUniformsType = Uniforms<FillPatternUniformValues>;
export type FillOutlinePatternUniformsType = Uniforms<FillOutlinePatternUniformValues>;

const fillUniforms = (context: WebGL2Context, locations: UniformLocations): FillUniformsType => ({
    'u_fill_translate': new Uniform2f(context, locations.u_fill_translate)
});

const fillPatternUniforms = (context: WebGL2Context, locations: UniformLocations): FillPatternUniformsType => ({
    'u_image': new Uniform1i(context, locations.u_image),
    'u_texsize': new Uniform2f(context, locations.u_texsize),
    'u_pixel_coord_upper': new Uniform2f(context, locations.u_pixel_coord_upper),
    'u_pixel_coord_lower': new Uniform2f(context, locations.u_pixel_coord_lower),
    'u_scale': new Uniform3f(context, locations.u_scale),
    'u_fade': new Uniform1f(context, locations.u_fade),
    'u_sdf_pattern': new Uniform1i(context, locations.u_sdf_pattern),
    'u_fill_translate': new Uniform2f(context, locations.u_fill_translate)
});

const fillOutlineUniforms = (context: WebGL2Context, locations: UniformLocations): FillOutlineUniformsType => ({
    'u_fill_translate': new Uniform2f(context, locations.u_fill_translate)
});

const fillOutlinePatternUniforms = (context: WebGL2Context, locations: UniformLocations): FillOutlinePatternUniformsType => ({
    'u_image': new Uniform1i(context, locations.u_image),
    'u_texsize': new Uniform2f(context, locations.u_texsize),
    'u_pixel_coord_upper': new Uniform2f(context, locations.u_pixel_coord_upper),
    'u_pixel_coord_lower': new Uniform2f(context, locations.u_pixel_coord_lower),
    'u_scale': new Uniform3f(context, locations.u_scale),
    'u_fade': new Uniform1f(context, locations.u_fade),
    'u_sdf_pattern': new Uniform1i(context, locations.u_sdf_pattern),
    'u_fill_translate': new Uniform2f(context, locations.u_fill_translate)
});

export {
    fillUniforms,
    fillPatternUniforms,
    fillOutlineUniforms,
    fillOutlinePatternUniforms
};
