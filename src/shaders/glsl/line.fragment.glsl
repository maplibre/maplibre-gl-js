in vec2 v_width2;
in vec2 v_normal;
in float v_gamma_scale;
#ifdef LINE_HEIGHT
in highp vec2 v_tile_pos;
#endif
#ifdef GLOBE
in float v_depth;
#endif

#pragma maplibre: define highp vec4 color
#pragma maplibre: define lowp float blur
#pragma maplibre: define lowp float opacity

void main() {
    #pragma maplibre: initialize highp vec4 color
    #pragma maplibre: initialize lowp float blur
    #pragma maplibre: initialize lowp float opacity

    clipAntimeridian();

    #ifdef LINE_HEIGHT
    // Neighboring tiles both hold the lines near their shared edge. The stencil that clips a line to its tile lies on
    // the ground, where it can't clip a raised line, so clip to the tile here or the line draws twice along the edge.
    if (any(lessThan(v_tile_pos, vec2(0.0))) || any(greaterThanEqual(v_tile_pos, vec2(8192.0)))) {
        discard;
    }
    #endif

    // Calculate the distance of the pixel from the line in pixels.
    float dist = length(v_normal) * v_width2.s;

    // Calculate the antialiasing fade factor. This is either when fading in
    // the line in case of an offset line (v_width2.t) or when fading out
    // (v_width2.s)
    float blur2 = (blur + 1.0 / u_device_pixel_ratio) * v_gamma_scale;
    float alpha = clamp(min(dist - (v_width2.t - blur2), v_width2.s - dist) / blur2, 0.0, 1.0);

    fragColor = color * (alpha * opacity);

    #ifdef LINE_DEPTH_PASS
    // A raised line writes depth only where it is opaque and inside its geometric edge, so its antialiased fringe and
    // translucent parts don't hide what is drawn behind it later. An interpolated opacity or color of 1 can land just below 1.0.
    if (alpha < 0.5 || color.a * opacity < 0.99) {
        discard;
    }
    #endif

    #ifdef GLOBE
    if (v_depth > 1.0) {
        // Hides lines that are visible on the backfacing side of the globe.
        // This is needed, because some hardware seems to apply glDepthRange first and then apply clipping, which is the wrong order.
        // Other layers fix this by using backface culling, but the line layer's geometry (actually drawn as polygons) is complex and partly resolved in the shader,
        // so we can't easily ensure that all triangles have the proper winding order in the vertex buffer creation step.
        // Thus we render line geometry without face culling, and clip the lines manually here.
        discard;
    }
    #endif

#ifdef OVERDRAW_INSPECTOR
    fragColor = vec4(1.0);
#endif
}
