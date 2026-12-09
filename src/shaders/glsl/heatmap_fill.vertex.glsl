layout(location = 0) in vec2 a_pos;

#pragma maplibre: define highp float weight

void main() {
    #pragma maplibre: initialize highp float weight

    // Polygons in the top and bottom rows of tiles come with special pole vertices, which the globe
    // places at the pole and Mercator drops, as `projectTile(a_pos, a_pos)` does; on the globe the
    // depth also clips what lies on the far side, since heatmaps draw without a depth test.
    float elevation = get_elevation(a_pos);
#ifdef GLOBE
    gl_Position = interpolateProjection(a_pos, projectToSphereOffset(a_pos, a_pos), elevation);
#else
    gl_Position = projectTileWithElevation(a_pos, elevation);
    if (a_pos.y < -32767.5 || a_pos.y > 32766.5) {
        gl_Position.z = -10000000.0;
    }
#endif
}
