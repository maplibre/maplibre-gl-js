uniform highp float u_tile_units_per_pixel;
uniform highp vec2 u_texture_size;

layout(location = 0) in vec2 a_pos;

out highp vec2 v_pos;
out highp float v_tile_units_per_pixel;
#ifdef GLOBE
out highp vec2 v_pole_scale;
out highp float v_pole;
#endif

#ifdef GLOBE
// Where `pos` lands in the scale texture, in texels.
vec2 projectToTexels(vec2 pos) {
    vec4 clip = interpolateProjection(pos, projectToSphereOffset(pos, pos), get_elevation(pos));
    return (clip.xy / clip.w * 0.5 + 0.5) * u_texture_size;
}
#endif

// Projects the tile's ground as heatmap_fill.vertex.glsl projects polygons, and carries its tile
// coordinates and how many tile units a pixel of ground is there, as the line kernel measures it.
// The globe's pole caps join the edge of the tile to the special pole vertices, whose tile
// coordinates say nothing of where they are, so the caps carry a scale worked out at each vertex,
// from where points a little across and down from it land, at the nearest corner of the tile for
// a pole vertex.
void main() {
    bool pole = a_pos.y < -32767.5 || a_pos.y > 32766.5;
    vec2 pos = pole ? clamp(a_pos, 0.0, 8192.0) : a_pos;
    v_pos = pos;
    v_tile_units_per_pixel = u_tile_units_per_pixel * projectLineThickness(pos.y);

    float elevation = get_elevation(a_pos);
#ifdef GLOBE
    vec2 here = projectToTexels(pos);
    vec2 across = (projectToTexels(pos + vec2(16.0, 0.0)) - here) / 16.0;
    vec2 down = (projectToTexels(pos + vec2(0.0, 16.0)) - here) / 16.0;
    v_pole_scale = v_tile_units_per_pixel * vec2(length(vec2(across.x, down.x)), length(vec2(across.y, down.y)));
    v_pole = pole ? 1.0 : 0.0;
    gl_Position = interpolateProjection(a_pos, projectToSphereOffset(a_pos, a_pos), elevation);
#else
    gl_Position = projectTileWithElevation(a_pos, elevation);
#endif
}
