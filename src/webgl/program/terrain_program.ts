import {
    Uniform1i,
    Uniform1f,
    Uniform4f
} from '../uniform_binding.ts';

import type {Uniforms, UniformLocations} from '../uniform_binding.ts';
import type {WebGL2Context} from '../../webgl/context.ts';
import type {TerrainUniformValues, TerrainDepthUniformValues, TerrainHeightUniformValues} from '../../render/uniform_values/terrain_uniform_values.ts';

export type TerrainPreludeUniformsType = {
    'u_depth': Uniform1i;
    'u_terrain': Uniform1i;
};

export type TerrainUniformsType = Uniforms<TerrainUniformValues>;
export type TerrainDepthUniformsType = Uniforms<TerrainDepthUniformValues>;
export type TerrainHeightUniformsType = Uniforms<TerrainHeightUniformValues>;

const terrainPreludeUniforms = (context: WebGL2Context, locations: UniformLocations): TerrainPreludeUniformsType => ({
    'u_depth': new Uniform1i(context, locations.u_depth),
    'u_terrain': new Uniform1i(context, locations.u_terrain)
});

const terrainUniforms = (context: WebGL2Context, locations: UniformLocations): TerrainUniformsType => ({
    'u_texture': new Uniform1i(context, locations.u_texture),
    'u_ele_delta': new Uniform1f(context, locations.u_ele_delta)
});

const terrainDepthUniforms = (context: WebGL2Context, locations: UniformLocations): TerrainDepthUniformsType => ({
    'u_ele_delta': new Uniform1f(context, locations.u_ele_delta)
});

const terrainHeightUniforms = (context: WebGL2Context, locations: UniformLocations): TerrainHeightUniformsType => ({
    'u_tile_bounds': new Uniform4f(context, locations.u_tile_bounds)
});

export {terrainUniforms, terrainDepthUniforms, terrainHeightUniforms, terrainPreludeUniforms};
