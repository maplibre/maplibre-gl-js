import {
    Uniform1i,
    Uniform1f,
    Uniform2f,
    Uniform4f
} from '../uniform_binding.ts';

import type {WebGL2Context} from '../../webgl/context.ts';
import type {Uniforms, UniformLocations} from '../uniform_binding.ts';
import type {ColorReliefUniformValues} from '../../render/uniform_values/color_relief_uniform_values.ts';

export type ColorReliefUniformsType = Uniforms<ColorReliefUniformValues>;

const colorReliefUniforms = (context: WebGL2Context, locations: UniformLocations): ColorReliefUniformsType => ({
    'u_image': new Uniform1i(context, locations.u_image),
    'u_unpack': new Uniform4f(context, locations.u_unpack),
    'u_dimension': new Uniform2f(context, locations.u_dimension),
    'u_elevation_stops': new Uniform1i(context, locations.u_elevation_stops),
    'u_color_stops': new Uniform1i(context, locations.u_color_stops),
    'u_color_ramp_size': new Uniform1i(context, locations.u_color_ramp_size),
    'u_opacity': new Uniform1f(context, locations.u_opacity),
    'u_resampling_nearest': new Uniform1i(context, locations.u_resampling_nearest)
});

export {colorReliefUniforms};
