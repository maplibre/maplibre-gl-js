uniform highp sampler2D u_image;
uniform highp vec2 u_ratio;

// The mean of u_image over the footprint of this texel, u_ratio texels of u_image on each side,
// with each texel of u_image weighted by how much of it the footprint covers.
void main() {
    highp vec2 lo = (gl_FragCoord.xy - 0.5) * u_ratio;
    highp vec2 hi = lo + u_ratio;
    ivec2 first = ivec2(floor(lo));
    ivec2 last = ivec2(ceil(hi)) - 1;
    ivec2 size = textureSize(u_image, 0);

    highp float sum = 0.0;
    for (int y = first.y; y <= last.y; y++) {
        highp float wy = min(hi.y, float(y + 1)) - max(lo.y, float(y));
        for (int x = first.x; x <= last.x; x++) {
            highp float wx = min(hi.x, float(x + 1)) - max(lo.x, float(x));
            sum += wx * wy * texelFetch(u_image, clamp(ivec2(x, y), ivec2(0), size - 1), 0).r;
        }
    }

    fragColor = vec4(sum / (u_ratio.x * u_ratio.y), 1.0, 1.0, 1.0);
}
