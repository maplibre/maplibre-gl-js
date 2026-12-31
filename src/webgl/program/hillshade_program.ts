import {
    Uniform1i,
    Uniform1f,
    Uniform2f,
    UniformColor,
    UniformFloatArray,
    UniformColorArray,
    UniformMatrix4f,
    Uniform4f
} from '../uniform_binding.ts';

import type {WebGL2Context} from '../../webgl/context.ts';
import type {Uniforms, UniformLocations} from '../uniform_binding.ts';
import type {HillshadeUniformValues, HillshadePrepareUniformValues} from '../../render/uniform_values/hillshade_uniform_values.ts';

export type HillshadeUniformsType = Uniforms<HillshadeUniformValues>;
export type HillshadePrepareUniformsType = Uniforms<HillshadePrepareUniformValues>;

const hillshadeUniforms = (context: WebGL2Context, locations: UniformLocations): HillshadeUniformsType => ({
    'u_image': new Uniform1i(context, locations.u_image),
    'u_latrange': new Uniform2f(context, locations.u_latrange),
    'u_exaggeration': new Uniform1f(context, locations.u_exaggeration),
    'u_altitudes': new UniformFloatArray(context, locations.u_altitudes),
    'u_azimuths': new UniformFloatArray(context, locations.u_azimuths),
    'u_accent': new UniformColor(context, locations.u_accent),
    'u_method': new Uniform1i(context, locations.u_method),
    'u_shadows': new UniformColorArray(context, locations.u_shadows),
    'u_highlights': new UniformColorArray(context, locations.u_highlights)
});

const hillshadePrepareUniforms = (context: WebGL2Context, locations: UniformLocations): HillshadePrepareUniformsType => ({
    'u_matrix': new UniformMatrix4f(context, locations.u_matrix),
    'u_image': new Uniform1i(context, locations.u_image),
    'u_dimension': new Uniform2f(context, locations.u_dimension),
    'u_zoom': new Uniform1f(context, locations.u_zoom),
    'u_unpack': new Uniform4f(context, locations.u_unpack),
    'u_log2_world_width': new Uniform1f(context, locations.u_log2_world_width)
});

export {
    hillshadeUniforms,
    hillshadePrepareUniforms
};
