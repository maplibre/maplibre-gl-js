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
    vec2 tile_pos = a_pos3d.xy;
    float ele = get_elevation(tile_pos);
    float ele_delta = a_pos3d.z == 1.0 ? u_ele_delta : 0.0;
#else
    vec2 tile_pos = a_pos;
    float ele = 0.0;
    float ele_delta = 0.0;
#endif
    gl_Position = projectTileFor3D(tile_pos, ele - ele_delta);
    v_fog_pos = (u_fog_matrix * vec4(tile_pos, ele, 1.0)).zw;
#ifdef GLOBE
    vec3 sphere_pos = projectToSphereOffset(tile_pos, tile_pos);
    vec3 elevated_pos = sphere_pos * (1.0 + ele / GLOBE_RADIUS) + globeTileOrigin() * (ele / GLOBE_RADIUS);
    float ratio = distance(elevated_pos, u_fog_camera_pos) / u_globe_fog_range.x;
    v_globe_fog_pos = vec2(ratio - 1.0, ratio * (1.0 - u_globe_fog_range.x / u_globe_fog_range.y));
#endif
}
