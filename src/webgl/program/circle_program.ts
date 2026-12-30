import {Uniform1i, Uniform1f, Uniform2f} from '../uniform_binding.ts';

import type {WebGL2Context} from '../../webgl/context.ts';
import type {Uniforms, UniformLocations} from '../uniform_binding.ts';
import type {CircleUniformValues} from '../../render/uniform_values/circle_uniform_values.ts';

export type CircleUniformsType = Uniforms<CircleUniformValues>;

const circleUniforms = (context: WebGL2Context, locations: UniformLocations): CircleUniformsType => ({
    'u_scale_with_map': new Uniform1i(context, locations.u_scale_with_map),
    'u_pitch_with_map': new Uniform1i(context, locations.u_pitch_with_map),
    'u_extrude_scale': new Uniform2f(context, locations.u_extrude_scale),
    'u_globe_extrude_scale': new Uniform1f(context, locations.u_globe_extrude_scale),
    'u_translate': new Uniform2f(context, locations.u_translate),
});

export {circleUniforms};
