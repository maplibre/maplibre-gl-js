import {Uniform1f, Uniform2f, Uniform3f, UniformColor, UniformMatrix4f} from '../uniform_binding.ts';

import type {Uniforms, UniformLocations} from '../uniform_binding.ts';
import type {WebGL2Context} from '../context.ts';
import type {FogUniformValues} from '../../render/uniform_values/fog_uniform_values.ts';

export type FogUniformsType = Uniforms<FogUniformValues>;

const fogUniforms = (context: WebGL2Context, locations: UniformLocations): FogUniformsType => ({
    'u_ele_delta': new Uniform1f(context, locations.u_ele_delta),
    'u_fog_matrix': new UniformMatrix4f(context, locations.u_fog_matrix),
    'u_fog_color': new UniformColor(context, locations.u_fog_color),
    'u_fog_ground_blend': new Uniform1f(context, locations.u_fog_ground_blend),
    'u_fog_ground_blend_opacity': new Uniform1f(context, locations.u_fog_ground_blend_opacity),
    'u_horizon_color': new UniformColor(context, locations.u_horizon_color),
    'u_horizon_fog_blend': new Uniform1f(context, locations.u_horizon_fog_blend),
    'u_fog_camera_pos': new Uniform3f(context, locations.u_fog_camera_pos),
    'u_globe_fog_range': new Uniform2f(context, locations.u_globe_fog_range),
    'u_sky_color': new UniformColor(context, locations.u_sky_color),
    'u_horizon': new Uniform2f(context, locations.u_horizon),
    'u_horizon_normal': new Uniform2f(context, locations.u_horizon_normal),
    'u_sky_horizon_blend': new Uniform1f(context, locations.u_sky_horizon_blend)
});

export {fogUniforms};
