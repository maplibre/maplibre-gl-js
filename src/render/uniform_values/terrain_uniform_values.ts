import type {vec4} from 'gl-matrix';

export type TerrainUniformValues = {
    'u_texture': number;
    'u_ele_delta': number;
};

export type TerrainDepthUniformValues = {
    'u_ele_delta': number;
};

export type TerrainHeightUniformValues = {
    'u_tile_bounds': vec4;
};

const terrainUniformValues = (
    eleDelta: number
): TerrainUniformValues => ({
    'u_texture': 0,
    'u_ele_delta': eleDelta
});

const terrainDepthUniformValues = (
    eleDelta: number
): TerrainDepthUniformValues => ({
    'u_ele_delta': eleDelta
});

/**
 * @param tileBounds - the tile's west and north edge and its width and height, as fractions of the height map
 */
const terrainHeightUniformValues = (
    tileBounds: [number, number, number, number]
): TerrainHeightUniformValues => ({
    'u_tile_bounds': tileBounds
});

export {terrainUniformValues, terrainDepthUniformValues, terrainHeightUniformValues};
