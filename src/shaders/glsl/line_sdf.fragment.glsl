uniform mediump float u_lineatlas_width;
uniform sampler2D u_image;
uniform float u_mix;

in vec2 v_normal;
in vec2 v_width2;
in vec2 v_tex_a;
in vec2 v_tex_b;
in vec2 v_dash_period;
in float v_gamma_scale;
#ifdef GLOBE
in float v_depth;
#endif

#pragma maplibre: define highp vec4 color
#pragma maplibre: define lowp float blur
#pragma maplibre: define lowp float opacity
#pragma maplibre: define mediump float width
#pragma maplibre: define lowp float floorwidth
#pragma maplibre: define mediump vec4 dasharray_from
#pragma maplibre: define mediump vec4 dasharray_to

void main() {
    #pragma maplibre: initialize highp vec4 color
    #pragma maplibre: initialize lowp float blur
    #pragma maplibre: initialize lowp float opacity
    #pragma maplibre: initialize mediump float width
    #pragma maplibre: initialize lowp float floorwidth
    #pragma maplibre: initialize mediump vec4 dasharray_from
    #pragma maplibre: initialize mediump vec4 dasharray_to

    clipAntimeridian();

    // Calculate the distance of the pixel from the line in pixels.
    float dist = length(v_normal) * v_width2.s;

    // Calculate the antialiasing fade factor. This is either when fading in
    // the line in case of an offset line (v_width2.t) or when fading out
    // (v_width2.s)
    float blur2 = (blur + 1.0 / u_device_pixel_ratio) * v_gamma_scale;
    float alpha = clamp(min(dist - (v_width2.t - blur2), v_width2.s - dist) / blur2, 0.0, 1.0);

    float sdfdist_a = texture(u_image, v_tex_a).a;
    float sdfdist_b = texture(u_image, v_tex_b).a;

    if (v_dash_period.y > 0.0) {
        // The atlas holds half a line width minus the distance to the nearest dash.
        // Measuring the line edge from that dash instead of from the center line rounds its ends.
        vec2 halfwidth = floor(u_lineatlas_width / vec2(dasharray_from.w, dasharray_to.w) / 2.0);
        vec2 along = max(halfwidth + 128.0 - 255.0 * vec2(sdfdist_a, sdfdist_b), 0.0) / u_lineatlas_width * v_dash_period;
        vec2 dashdist = vec2(length(vec2(along.x, dist)), length(vec2(along.y, dist)));
        vec2 dashalpha = clamp((v_width2.s - dashdist) / blur2, 0.0, 1.0);
        alpha = mix(dashalpha.x, dashalpha.y, u_mix);
    } else {
        float sdfdist = mix(sdfdist_a, sdfdist_b, u_mix);
        float sdfgamma = (u_lineatlas_width / 256.0 / u_device_pixel_ratio) / min(dasharray_from.w, dasharray_to.w);
        alpha *= smoothstep(0.5 - sdfgamma / floorwidth, 0.5 + sdfgamma / floorwidth, sdfdist);
    }

    fragColor = color * (alpha * opacity);

    #ifdef GLOBE
    if (v_depth > 1.0) {
        // See comment in line.fragment.glsl
        discard;
    }
    #endif

#ifdef OVERDRAW_INSPECTOR
    fragColor = vec4(1.0);
#endif
}
