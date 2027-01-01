import {type Uniforms, type UniformLocations, Uniform1f, Uniform3f, UniformMatrix4f} from '../uniform_binding.ts';

import type {WebGL2Context} from '../../webgl/context.ts';
import type {AtmosphereUniformValues} from '../../render/uniform_values/atmosphere_uniform_values.ts';

export type atmosphereUniformsType = Uniforms<AtmosphereUniformValues>;

const atmosphereUniforms = (context: WebGL2Context, locations: UniformLocations): atmosphereUniformsType => ({
    'u_sun_pos': new Uniform3f(context, locations.u_sun_pos),
    'u_atmosphere_blend': new Uniform1f(context, locations.u_atmosphere_blend),
    'u_globe_position': new Uniform3f(context, locations.u_globe_position),
    'u_globe_radius': new Uniform1f(context, locations.u_globe_radius),
    'u_inv_proj_matrix': new UniformMatrix4f(context, locations.u_inv_proj_matrix),
});

export {atmosphereUniforms};
