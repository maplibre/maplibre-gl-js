import {
    Uniform1i,
    Uniform1f,
    Uniform2f,
    Uniform3f
} from '../uniform_binding.ts';

import type {WebGL2Context} from '../../webgl/context.ts';
import type {Uniforms, UniformLocations} from '../uniform_binding.ts';
import type {FillExtrusionUniformValues, FillExtrusionPatternUniformValues} from '../../render/uniform_values/fill_extrusion_uniform_values.ts';

export type FillExtrusionUniformsType = Uniforms<FillExtrusionUniformValues>;
export type FillExtrusionPatternUniformsType = Uniforms<FillExtrusionPatternUniformValues>;

const fillExtrusionUniforms = (context: WebGL2Context, locations: UniformLocations): FillExtrusionUniformsType => ({
    'u_lightpos': new Uniform3f(context, locations.u_lightpos),
    'u_lightpos_globe': new Uniform3f(context, locations.u_lightpos_globe),
    'u_lightintensity': new Uniform1f(context, locations.u_lightintensity),
    'u_lightcolor': new Uniform3f(context, locations.u_lightcolor),
    'u_lightambient': new Uniform3f(context, locations.u_lightambient),
    'u_lightmincolor': new Uniform3f(context, locations.u_lightmincolor),
    'u_vertical_gradient': new Uniform1f(context, locations.u_vertical_gradient),
    'u_fill_translate': new Uniform2f(context, locations.u_fill_translate),
    'u_ao_wall_intensity': new Uniform1f(context, locations.u_ao_wall_intensity),
    'u_ao_wall_radius': new Uniform1f(context, locations.u_ao_wall_radius),
});

const fillExtrusionPatternUniforms = (context: WebGL2Context, locations: UniformLocations): FillExtrusionPatternUniformsType => ({
    'u_lightpos': new Uniform3f(context, locations.u_lightpos),
    'u_lightpos_globe': new Uniform3f(context, locations.u_lightpos_globe),
    'u_lightintensity': new Uniform1f(context, locations.u_lightintensity),
    'u_lightcolor': new Uniform3f(context, locations.u_lightcolor),
    'u_lightambient': new Uniform3f(context, locations.u_lightambient),
    'u_lightmincolor': new Uniform3f(context, locations.u_lightmincolor),
    'u_vertical_gradient': new Uniform1f(context, locations.u_vertical_gradient),
    'u_height_factor': new Uniform1f(context, locations.u_height_factor),
    'u_fill_translate': new Uniform2f(context, locations.u_fill_translate),
    'u_ao_wall_intensity': new Uniform1f(context, locations.u_ao_wall_intensity),
    'u_ao_wall_radius': new Uniform1f(context, locations.u_ao_wall_radius),
    // pattern uniforms
    'u_image': new Uniform1i(context, locations.u_image),
    'u_texsize': new Uniform2f(context, locations.u_texsize),
    'u_pixel_coord_upper': new Uniform2f(context, locations.u_pixel_coord_upper),
    'u_pixel_coord_lower': new Uniform2f(context, locations.u_pixel_coord_lower),
    'u_scale': new Uniform3f(context, locations.u_scale),
    'u_fade': new Uniform1f(context, locations.u_fade)
});

export {
    fillExtrusionUniforms,
    fillExtrusionPatternUniforms
};
