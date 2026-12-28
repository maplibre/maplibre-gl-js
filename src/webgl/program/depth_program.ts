import {Uniform1f} from '../uniform_binding.ts';

import type {WebGL2Context} from '../context.ts';
import type {UniformValues, UniformLocations} from '../uniform_binding.ts';

export type DepthUniformsType = {
    'u_elevation': Uniform1f;
};

export const depthUniforms = (context: WebGL2Context, locations: UniformLocations): DepthUniformsType => ({
    'u_elevation': new Uniform1f(context, locations.u_elevation)
});

/** @param elevation - the elevation in meters at which the globe is written to the depth buffer. */
export const depthUniformValues = (elevation: number): UniformValues<DepthUniformsType> => ({
    'u_elevation': elevation
});
