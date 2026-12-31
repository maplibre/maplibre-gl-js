export type DepthUniformValues = {
    'u_elevation': number;
};

/** @param elevation - the elevation in meters at which the globe is written to the depth buffer. */
export const depthUniformValues = (elevation: number): DepthUniformValues => ({
    'u_elevation': elevation
});
