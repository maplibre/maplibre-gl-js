import {UniformColor, Uniform1i, Uniform1f} from '../uniform_binding.ts';

import type {WebGL2Context} from '../../webgl/context.ts';
import type {Uniforms, UniformLocations} from '../uniform_binding.ts';
import type {DebugUniformValues} from '../../render/uniform_values/debug_uniform_values.ts';

export type DebugUniformsType = Uniforms<DebugUniformValues>;

const debugUniforms = (context: WebGL2Context, locations: UniformLocations): DebugUniformsType => ({
    'u_color': new UniformColor(context, locations.u_color),
    'u_overlay': new Uniform1i(context, locations.u_overlay),
    'u_overlay_scale': new Uniform1f(context, locations.u_overlay_scale)
});

export {debugUniforms};
