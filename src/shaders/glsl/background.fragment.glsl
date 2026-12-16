uniform vec4 u_color;
uniform float u_opacity;

void main() {
    fragColor = u_color * u_opacity;

    fragColor.rgb *= u_ground_light;

#ifdef OVERDRAW_INSPECTOR
    fragColor = vec4(1.0);
#endif
}
