import {Uniform1f} from '../uniform_binding.ts';

import type {WebGL2Context} from '../context.ts';
import type {Uniforms, UniformLocations} from '../uniform_binding.ts';
import type {DepthUniformValues} from '../../render/uniform_values/depth_uniform_values.ts';

export type DepthUniformsType = Uniforms<DepthUniformValues>;

export const depthUniforms = (context: WebGL2Context, locations: UniformLocations): DepthUniformsType => ({
    'u_elevation': new Uniform1f(context, locations.u_elevation)
});
