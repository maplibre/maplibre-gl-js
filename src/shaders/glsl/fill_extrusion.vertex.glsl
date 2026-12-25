uniform vec3 u_lightcolor;
uniform lowp vec3 u_lightpos;
uniform lowp vec3 u_lightpos_globe;
uniform lowp float u_lightintensity;
uniform vec3 u_lightambient;
uniform vec3 u_lightmincolor;
uniform float u_vertical_gradient;
uniform vec2 u_fill_translate;

#ifdef WALL_AMBIENT_OCCLUSION
    uniform float u_ao_wall_radius;
#endif

layout(location = 0) in vec2 a_pos;
layout(location = 1) in ivec4 a_normal_ed;

#ifdef TERRAIN3D
    layout(location = 2) in vec2 a_centroid;
#endif


out vec4 v_color;

#ifdef WALL_AMBIENT_OCCLUSION
    // The lit colour with the ambient part of the lighting removed.
    out vec3 v_color_without_ambient;
    // Height above the ground divided by the radius; 1 on roofs.
    out mediump float v_ao_wall_height;
#endif

#ifdef ELEVATION_COLOR
    uniform highp float u_color_ramp_meters_per_texel;

    // Height above the ground in texels of the color ramp, negative in the basement that terrain adds below it.
    out highp float v_color_ramp_position;
    out float v_directional;
    out float v_gradient;
#endif

#pragma maplibre: define highp float base
#pragma maplibre: define highp float height

#pragma maplibre: define highp vec4 color
#pragma maplibre: define highp float opacity

// Assign final color based on surface color, ambient light, and directional light,
// clamped from below by u_lightmincolor, which tints shading with the complementary
// (opposite) color to the light color unless the style sets an ambient light
vec3 shade(vec4 color, vec3 lighting) {
    return clamp(color.rgb * lighting, u_lightmincolor, vec3(1.0));
}

void main() {
    #pragma maplibre: initialize highp float base
    #pragma maplibre: initialize highp float height
    #pragma maplibre: initialize highp vec4 color
    #pragma maplibre: initialize highp float opacity

    opacity = clamp(opacity, 0.0, 1.0);
    if (opacity <= 0.0) {
        gl_Position = vec4(-2.0, -2.0, -2.0, 1.0);
        return;
    }

    vec3 normal = vec3(a_normal_ed.xyz);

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
    vec2 posInTile = a_pos + u_fill_translate;

    #ifdef GLOBE
        vec3 spherePos = projectToSphereOffset(posInTile, a_pos);
        gl_Position = interpolateProjectionFor3D(posInTile, spherePos, elevation);
    #else
        gl_Position = u_projection_matrix * vec4(posInTile, elevation, 1.0);
    #endif

    // Relative luminance (how dark/bright is the surface color?)
    float colorvalue = color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722;

    v_color = vec4(0.0, 0.0, 0.0, 1.0);

    // Add slight ambient lighting so no extrusions are totally black
    vec4 ambientlight = vec4(0.03, 0.03, 0.03, 1.0);
    color += ambientlight;

    // Calculate cos(theta), where theta is the angle between surface normal and diffuse light ray
    vec3 normalForLighting = normal / 16384.0;
    float directional = clamp(dot(normalForLighting, u_lightpos), 0.0, 1.0);

    #ifdef GLOBE
        mat3 rotMatrix = globeGetRotationMatrix(globeTileOrigin() + spherePos);
        normalForLighting = rotMatrix * normalForLighting;
        // Interpolate dot product result instead of normals and light direction
        directional = mix(directional, clamp(dot(normalForLighting, u_lightpos_globe), 0.0, 1.0), u_projection_transition);
    #endif

    // Adjust directional so that
    // the range of values for highlight/shading is narrower
    // with lower light intensity
    // and with lighter/brighter surface colors
    float peak = max(1.0 - colorvalue + u_lightintensity, 1.0);
    float direct = (peak - (1.0 - u_lightintensity)) * directional;

    // Add gradient along z axis of side surfaces
    float gradient = 1.0;
    if (normal.z == 0.0) {
        // This avoids another branching statement, but multiplies by a constant of 0.84 if no vertical gradient,
        // and otherwise calculates the gradient based on base + height
        gradient =
            (1.0 - u_vertical_gradient) +
            (u_vertical_gradient * clamp((t + gradient_base) * pow(gradient_height / 150.0, 0.5), mix(0.7, 0.98, 1.0 - u_lightintensity), 1.0));
    }

    vec3 directLighting = direct * u_lightcolor * gradient;
    v_color.rgb += shade(color, u_lightambient * gradient + directLighting);
    v_color *= opacity;

    #ifdef WALL_AMBIENT_OCCLUSION
        #ifdef TERRAIN3D
            float ground = get_elevation(a_pos);
        #else
            float ground = 0.0;
        #endif
        v_color_without_ambient = shade(color, directLighting) * opacity;
        v_ao_wall_height = normal.z == 0.0 ? (elevation - ground) / u_ao_wall_radius : 1.0;
    #endif

    #ifdef ELEVATION_COLOR
        float height_above_ground = t > 0.0 ? gradient_height : gradient_base + base_terrain3d_offset - height_terrain3d_offset;
        // Where a color starts exactly at a roof or at an end of a wall, rounding could give either color.
        // The fiftieth of a texel puts the roof and the foot of the wall above that edge and the top of the wall below it.
        float offset_from_edge = normal.z == 0.0 && t > 0.0 ? -0.02 : 0.02;
        v_color_ramp_position = height_above_ground / u_color_ramp_meters_per_texel + offset_from_edge;
        v_directional = directional;
        v_gradient = gradient;
    #endif
}
