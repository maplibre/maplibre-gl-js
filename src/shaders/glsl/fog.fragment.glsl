uniform vec4 u_fog_color;
uniform vec4 u_horizon_color;
uniform float u_fog_ground_blend;
uniform float u_fog_ground_blend_opacity;
uniform float u_horizon_fog_blend;

in highp vec2 v_fog_pos;

#ifdef GLOBE
uniform vec4 u_sky_color;
uniform vec2 u_horizon;
uniform vec2 u_horizon_normal;
uniform float u_sky_horizon_blend;

in highp vec2 v_globe_fog_pos;

highp float getFogDepth() {
    highp float fog_depth = v_globe_fog_pos.x / max(v_globe_fog_pos.y, 1e-12);
    if (u_projection_transition <= 0.999) {
        fog_depth = mix(v_fog_pos.x / v_fog_pos.y * 0.5 + 0.5, fog_depth, u_projection_transition);
    }
    return fog_depth;
}
#else
highp float getFogDepth() {
    return v_fog_pos.x / v_fog_pos.y * 0.5 + 0.5;
}
#endif

const float gamma = 2.2;

vec4 gammaToLinear(vec4 color) {
    return pow(color, vec4(gamma));
}

vec4 linearToGamma(vec4 color) {
    return pow(color, vec4(1.0 / gamma));
}

void main() {
    clipAntimeridian();
    highp float fog_depth = getFogDepth();
    if (fog_depth <= u_fog_ground_blend) {
        discard;
    }
    float blend_color = u_horizon_fog_blend < 1.0 ? smoothstep(u_horizon_fog_blend, 1.0, fog_depth) : 0.0;
    vec4 fog_horizon_color_linear = mix(gammaToLinear(u_fog_color), gammaToLinear(u_horizon_color), blend_color);
    vec4 color = linearToGamma(fog_horizon_color_linear);
#ifdef GLOBE
    float above_horizon = max(dot(gl_FragCoord.xy - u_horizon, u_horizon_normal), 0.0) * (1.0 - u_projection_transition);
    if (above_horizon > 0.0) {
        float sky_blend = u_sky_horizon_blend > 0.0 ? pow(max(1.0 - above_horizon / u_sky_horizon_blend, 0.0), 2.0) : 0.0;
        color = mix(u_sky_color, color, mix(1.0, sky_blend, smoothstep(0.9, 1.0, fog_depth)));
    }
#endif
    float factor_fog = clamp((fog_depth - u_fog_ground_blend) / (1.0 - u_fog_ground_blend), 0.0, 1.0);
    fragColor = color * pow(factor_fog, 2.0) * u_fog_ground_blend_opacity;
}
