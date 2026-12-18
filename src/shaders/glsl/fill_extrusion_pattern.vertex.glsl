uniform vec2 u_pixel_coord_upper;
uniform vec2 u_pixel_coord_lower;
uniform float u_height_factor;
uniform vec3 u_scale;
uniform float u_vertical_gradient;
uniform vec2 u_fill_translate;

uniform vec3 u_lightcolor;
uniform lowp vec3 u_lightpos;
uniform lowp vec3 u_lightpos_globe;
uniform lowp float u_lightintensity;

layout(location = 0) in vec2 a_pos;
layout(location = 1) in ivec4 a_normal_ed;

#ifdef TERRAIN3D
    layout(location = 2) in vec2 a_centroid;
#endif

#ifdef HAS_ROOFS
    #ifdef TERRAIN3D
        layout(location = 3) in vec2 a_roof;
    #else
        layout(location = 2) in vec2 a_roof;
    #endif
#endif

#ifdef GLOBE
    out vec3 v_sphere_pos;
#endif

out vec2 v_pos_a;
out vec2 v_pos_b;
out vec4 v_lighting;

#pragma maplibre: define lowp float base
#pragma maplibre: define lowp float height
#pragma maplibre: define lowp vec4 pattern_from
#pragma maplibre: define lowp vec4 pattern_to
#pragma maplibre: define lowp float pixel_ratio_from
#pragma maplibre: define lowp float pixel_ratio_to
#pragma maplibre: define highp float opacity
#ifdef HAS_ROOF_HEIGHT
    #pragma maplibre: define highp float roof_height
#endif

void main() {
    #pragma maplibre: initialize lowp float base
    #pragma maplibre: initialize lowp float height
    #pragma maplibre: initialize mediump vec4 pattern_from
    #pragma maplibre: initialize mediump vec4 pattern_to
    #pragma maplibre: initialize lowp float pixel_ratio_from
    #pragma maplibre: initialize lowp float pixel_ratio_to
    #pragma maplibre: initialize highp float opacity
    #ifdef HAS_ROOF_HEIGHT
        #pragma maplibre: initialize highp float roof_height
    #endif

    opacity = clamp(opacity, 0.0, 1.0);
    if (opacity <= 0.0) {
        gl_Position = vec4(-2.0, -2.0, -2.0, 1.0);
        return;
    }

    vec2 pattern_tl_a = pattern_from.xy;
    vec2 pattern_br_a = pattern_from.zw;
    vec2 pattern_tl_b = pattern_to.xy;
    vec2 pattern_br_b = pattern_to.zw;

    float tileRatio = u_scale.x;
    float fromScale = u_scale.y;
    float toScale = u_scale.z;

    vec3 normal = vec3(a_normal_ed.xyz);
    float edgedistance = float(a_normal_ed.w);

    vec2 display_size_a = (pattern_br_a - pattern_tl_a) / pixel_ratio_from;
    vec2 display_size_b = (pattern_br_b - pattern_tl_b) / pixel_ratio_to;

    // The vertical gradient describes the structure itself, so it keeps the extrusion's own
    // base and height before the terrain elevation is added to them below.
    float gradient_base = max(0.0, base);
    float gradient_height = max(0.0, height);

    #ifdef TERRAIN3D
	    // Raise the "ceiling" of elements by the elevation of the centroid, in meters.
        float height_terrain3d_offset = get_elevation(a_centroid);
        // To avoid having buildings "hang above a slope", create a "basement"
        // by lowering the "floor" of ground-level (and below) elements.
        // This is in addition to the elevation of the centroid, in meters.
        float base_terrain3d_offset = height_terrain3d_offset - (base > 0.0 ? 0.0 : 10.0);
    #else
        float height_terrain3d_offset = 0.0;
        float base_terrain3d_offset = 0.0;
    #endif
    // Sub-terranian "floors and ceilings" are clamped to ground-level.
    // 3D Terrain offsets, if applicable, are applied on the result.
    base = max(0.0, base) + base_terrain3d_offset;
    height = max(0.0, height) + height_terrain3d_offset;

    float t = float(a_normal_ed.x & 1);
    float elevation = t > 0.0 ? height : base;

    #ifdef HAS_ROOFS
        if (a_roof.x >= 0.0) {
            #ifdef HAS_ROOF_HEIGHT
                float roof_R = a_roof.y == 0.0 ? 0.0 : max(0.0, roof_height);
            #else
                float roof_R = max(0.0, a_roof.y) / 100.0;
            #endif
            float roof_R_prime = min(roof_R, max(0.0, gradient_height - gradient_base));
            elevation = height - roof_R_prime * (1.0 - a_roof.x / 32767.0);
            if (normal.z != 0.0) normal.xy *= roof_R_prime;
        }
    #endif

    vec2 posInTile = a_pos + u_fill_translate;

    #ifdef GLOBE
        vec3 spherePos = projectToSphereOffset(posInTile, a_pos);
        vec3 elevatedPos = (globeTileOrigin() + spherePos) * (1.0 + elevation / GLOBE_RADIUS);
        v_sphere_pos = elevatedPos;
        gl_Position = interpolateProjectionFor3D(posInTile, spherePos, elevation);
    #else
        gl_Position = u_projection_matrix * vec4(posInTile, elevation, 1.0);
    #endif

    vec2 pos = a_normal_ed.z != 0
        ? a_pos // extrusion top - note the lack of u_fill_translate, because translation should not affect the pattern
        : vec2(edgedistance, elevation * u_height_factor); // extrusion side

    v_pos_a = get_pattern_pos(u_pixel_coord_upper, u_pixel_coord_lower, fromScale * display_size_a, tileRatio, pos);
    v_pos_b = get_pattern_pos(u_pixel_coord_upper, u_pixel_coord_lower, toScale * display_size_b, tileRatio, pos);

    v_lighting = vec4(0.0, 0.0, 0.0, 1.0);
    #ifdef HAS_ROOFS
        vec3 normalForLighting = normalize(normal / 16384.0);
    #else
        vec3 normalForLighting = normal / 16383.0;
    #endif
    float directional = clamp(dot(normalForLighting, u_lightpos), 0.0, 1.0);
    directional = mix((1.0 - u_lightintensity), max((0.5 + u_lightintensity), 1.0), directional);

    if (normal.z == 0.0) {
        // This avoids another branching statement, but multiplies by a constant of 0.84 if no vertical gradient,
        // and otherwise calculates the gradient based on base + height
        directional *= (
            (1.0 - u_vertical_gradient) +
            (u_vertical_gradient * clamp((t + gradient_base) * pow(gradient_height / 150.0, 0.5), mix(0.7, 0.98, 1.0 - u_lightintensity), 1.0)));
    }

    v_lighting.rgb += clamp(directional * u_lightcolor, mix(vec3(0.0), vec3(0.3), 1.0 - u_lightcolor), vec3(1.0));
    v_lighting *= opacity;
}
