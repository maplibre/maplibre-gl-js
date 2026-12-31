import {Uniform1i, Uniform1f, Uniform2f} from '../uniform_binding.ts';

import type {WebGL2Context} from '../../webgl/context.ts';
import type {Uniforms, UniformLocations} from '../uniform_binding.ts';
import type {LayerCompositeUniformValues} from '../../render/uniform_values/layer_composite_uniform_values.ts';

export type LayerCompositeUniformsType = Uniforms<LayerCompositeUniformValues>;

export const layerCompositeUniforms = (context: WebGL2Context, locations: UniformLocations): LayerCompositeUniformsType => ({
    'u_image': new Uniform1i(context, locations.u_image),
    'u_backdrop': new Uniform1i(context, locations.u_backdrop),
    'u_backdrop_offset': new Uniform2f(context, locations.u_backdrop_offset),
    'u_opacity': new Uniform1f(context, locations.u_opacity)
});
