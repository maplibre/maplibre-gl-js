in vec4 v_color;

#ifdef WALL_AMBIENT_OCCLUSION
    uniform lowp float u_ao_wall_intensity;
    in vec3 v_color_without_ambient;
    in mediump float v_ao_wall_height;
#endif

#ifdef ELEVATION_COLOR
    uniform highp vec3 u_lightcolor;
    uniform lowp float u_lightintensity;
    uniform highp vec3 u_lightambient;
    uniform highp vec3 u_lightmincolor;
    uniform sampler2D u_color_ramp;
    // Height above the ground, in meters, at the end of the ramp.
    uniform highp float u_color_ramp_height;

    in highp float v_height_above_ground;
    in float v_directional;
    in float v_gradient;

    // The hundredth of a texel keeps a roof whose height is the start of a texel in it, whatever way that height is rounded.
    vec3 colorAtHeight() {
        highp float position = v_height_above_ground / u_color_ramp_height + 0.01 / float(textureSize(u_color_ramp, 0).x);
        return texture(u_color_ramp, vec2(position, 0.5)).rgb;
    }

    // Lights a color the way the vertex shader does. How bright the light is depends on the color,
    // so a color that changes along the wall has to be lit per fragment.
    vec3 shade(vec3 color, vec3 ambient) {
        float colorvalue = dot(color, vec3(0.2126, 0.7152, 0.0722));
        float peak = max(1.0 - colorvalue + u_lightintensity, 1.0);
        float direct = (peak - (1.0 - u_lightintensity)) * v_directional;
        return clamp((color + 0.03) * (ambient + direct * u_lightcolor) * v_gradient, u_lightmincolor, vec3(1.0));
    }
#endif

void main() {
    fragColor = v_color;

    #ifdef ELEVATION_COLOR
        vec3 color = colorAtHeight();
        fragColor.rgb = shade(color, u_lightambient) * v_color.a;
    #endif

    #ifdef WALL_AMBIENT_OCCLUSION
        // (1 - s)^1.5 approximates the share of ambient light the ground blocks within the radius.
        float oneMinusS = 1.0 - clamp(v_ao_wall_height, 0.0, 1.0);
        float occlusion = u_ao_wall_intensity * oneMinusS * sqrt(oneMinusS);
        #ifdef ELEVATION_COLOR
            vec3 colorWithoutAmbient = shade(color, vec3(0.0)) * v_color.a;
        #else
            vec3 colorWithoutAmbient = v_color_without_ambient;
        #endif
        fragColor.rgb = mix(fragColor.rgb, colorWithoutAmbient, occlusion);
    #endif

    #ifdef OVERDRAW_INSPECTOR
        fragColor = vec4(1.0);
    #endif
}
