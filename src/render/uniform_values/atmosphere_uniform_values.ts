import type {mat4, vec3} from 'gl-matrix';

export type AtmosphereUniformValues = {
    'u_sun_pos': vec3;
    'u_atmosphere_blend': number;
    'u_globe_position': vec3;
    'u_globe_radius': number;
    'u_inv_proj_matrix': mat4;
};

const atmosphereUniformValues = (
    sunPos: vec3,
    atmosphereBlend: number,
    globePosition: vec3,
    globeRadius: number,
    invProjMatrix: mat4,
): AtmosphereUniformValues => ({
    'u_sun_pos': sunPos,
    'u_atmosphere_blend': atmosphereBlend,
    'u_globe_position': globePosition,
    'u_globe_radius': globeRadius,
    'u_inv_proj_matrix': invProjMatrix,
});

export {atmosphereUniformValues};
