#ifdef TERRAIN3D
layout(location = 0) in vec3 a_pos3d;
uniform float u_ele_delta;
#else
layout(location = 0) in vec2 a_pos;
#endif

uniform mat4 u_fog_matrix;
out highp vec2 v_fog_pos;

#ifdef GLOBE
uniform vec3 u_fog_camera_pos;
uniform vec2 u_globe_fog_range;
out highp vec2 v_globe_fog_pos;
#endif

invariant gl_Position;

void main() {
#ifdef TERRAIN3D
    float ele = get_elevation(a_pos3d.xy);
    float ele_delta = a_pos3d.z == 1.0 ? u_ele_delta : 0.0;
    gl_Position = projectTileFor3D(a_pos3d.xy, ele - ele_delta);
    v_fog_pos = (u_fog_matrix * vec4(a_pos3d.xy, ele, 1.0)).zw;
#else
    gl_Position = projectTileFor3D(a_pos, 0.0);
    v_fog_pos = (u_fog_matrix * vec4(a_pos, 0.0, 1.0)).zw;
#ifdef GLOBE
    vec3 sphere_pos = projectToSphereOffset(a_pos, a_pos);
    float ratio = distance(sphere_pos, u_fog_camera_pos) / u_globe_fog_range.x;
    v_globe_fog_pos = vec2(ratio - 1.0, ratio * (1.0 - u_globe_fog_range.x / u_globe_fog_range.y));
#endif
#endif
}
