uniform highp float u_level;
uniform highp float u_levels_per_doubling;
uniform highp vec2 u_radius_range;
uniform highp vec2 u_screen_share;

layout(location = 0) in vec2 a_pos;

// The share of this polygon's weight that the blur at u_level carries: all of it at the polygon's
// own level, falling linearly to none one level away, so that the shares of the two levels around
// its radius add up to the whole.
out highp float v_share;

#pragma maplibre: define highp float weight
#pragma maplibre: define highp float radius

void main() {
    #pragma maplibre: initialize highp float weight
    #pragma maplibre: initialize highp float radius

    float level = u_levels_per_doubling * log2(clamp(radius, u_radius_range.x, u_radius_range.y));
    v_share = max(1.0 - abs(level - u_level), 0.0);
    if (v_share == 0.0) {
        // Outside the clip volume, which drops the triangles before any fragment is shaded.
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }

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

    // Shrinks the screen to the middle of the texture, which leaves the margin around it to what
    // lies just past the screen's edges.
    gl_Position.xy *= u_screen_share;
}
