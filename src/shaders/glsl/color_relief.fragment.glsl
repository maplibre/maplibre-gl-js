#ifdef GL_ES
precision highp float;
#endif

uniform sampler2D u_image;
uniform vec4 u_unpack;
uniform sampler2D u_elevation_stops;
uniform sampler2D u_color_stops;
uniform int u_color_ramp_size;
uniform float u_opacity;
uniform bool u_resampling_nearest;

in vec2 v_pos;

float getTexelElevation(ivec2 texel) {
    // Convert encoded elevation value to meters
    vec4 data = texelFetch(u_image, texel, 0) * 255.0;
    data.a = -1.0;
    return dot(data, u_unpack);
}

// The texels are unpacked first and the elevations interpolated afterwards, like the terrain does.
// Letting the GPU filter the packed bytes is exact in theory, but some GPUs (Apple) filter each
// 8-bit channel with only 1/16 of a unit of precision; multiplied by the red factor, that error
// shows up as teeth along color boundaries.
float getElevation(vec2 coord) {
    ivec2 size = textureSize(u_image, 0);
    if (u_resampling_nearest) {
        return getTexelElevation(clamp(ivec2(floor(coord * vec2(size))), ivec2(0), size - 1));
    }
    vec2 pos = coord * vec2(size) - 0.5;
    vec2 f = fract(pos);
    ivec2 p0 = clamp(ivec2(floor(pos)), ivec2(0), size - 1);
    ivec2 p1 = clamp(ivec2(floor(pos)) + 1, ivec2(0), size - 1);
    float e00 = getTexelElevation(p0);
    float e10 = getTexelElevation(ivec2(p1.x, p0.y));
    float e01 = getTexelElevation(ivec2(p0.x, p1.y));
    float e11 = getTexelElevation(p1);
    return mix(mix(e00, e10, f.x), mix(e01, e11, f.x), f.y);
}

float getElevationStop(int stop) {
    // Convert encoded elevation value to meters
    vec4 data = texelFetch(u_elevation_stops, ivec2(stop, 0), 0) * 255.0;
    data.a = -1.0;
    return dot(data, u_unpack);
}

void main() {
    float el = getElevation(v_pos);

    // Binary search
    int r = (u_color_ramp_size - 1);
    int l = 0;
    float el_l = getElevationStop(l);
    float el_r = getElevationStop(r);
    while(r - l > 1)
    {
        int m = (r + l) / 2;
        float el_m = getElevationStop(m);
        if(el < el_m)
        {
            r = m;
            el_r = el_m;
        }
        else
        {
            l = m;
            el_l = el_m;
        }
    }

    float x = (float(l) + (el - el_l) / (el_r - el_l) + 0.5)/float(u_color_ramp_size);
    fragColor = u_opacity*texture(u_color_stops, vec2(x, 0));

    fragColor.rgb *= u_ground_light;

#ifdef OVERDRAW_INSPECTOR
    fragColor = vec4(1.0);
#endif
}
