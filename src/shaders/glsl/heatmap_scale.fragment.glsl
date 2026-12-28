uniform highp float u_texel_size;

in highp vec2 v_pos;
in highp float v_tile_units_per_pixel;
#ifdef GLOBE
in highp vec2 v_pole_scale;
in highp float v_pole;
#endif

// How many screen pixels a pixel of ground spans here, across the screen in r and down it in g: the
// spread, along each screen axis, of a circle on the ground one pixel across.
void main() {
#ifdef GLOBE
    if (v_pole > 0.0) {
        fragColor = vec4(v_pole_scale * u_texel_size, 0.0, 1.0);
        return;
    }
#endif
    highp vec2 across = dFdx(v_pos);
    highp vec2 down = dFdy(v_pos);
    highp float area = abs(across.x * down.y - across.y * down.x);
    highp float scale = v_tile_units_per_pixel * u_texel_size / max(area, 1e-20);
    fragColor = vec4(scale * length(down), scale * length(across), 0.0, 1.0);
}
