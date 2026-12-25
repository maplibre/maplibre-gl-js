uniform float u_elevation;

layout(location = 0) in vec2 a_pos;

invariant gl_Position;

void main() {
    #ifdef GLOBE
        gl_Position = projectTileFor3D(a_pos, u_elevation);
    #else
        gl_Position = u_projection_matrix * vec4(a_pos, u_elevation, 1.0);
    #endif
}
