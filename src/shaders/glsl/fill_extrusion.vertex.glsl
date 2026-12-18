uniform vec3 u_lightcolor;
uniform lowp vec3 u_lightpos;
uniform lowp vec3 u_lightpos_globe;
uniform lowp float u_lightintensity;
uniform float u_vertical_gradient;
uniform vec2 u_fill_translate;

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

out vec4 v_color;

#pragma maplibre: define highp float base
#pragma maplibre: define highp float height

#pragma maplibre: define highp vec4 color
#pragma maplibre: define highp float opacity
#ifdef HAS_ROOF_COLOR
    #pragma maplibre: define highp vec4 roof_color
#endif
#ifdef HAS_ROOF_HEIGHT
    #pragma maplibre: define highp float roof_height
#endif

void main() {
    #pragma maplibre: initialize highp float base
    #pragma maplibre: initialize highp float height
    #pragma maplibre: initialize highp vec4 color
    #pragma maplibre: initialize highp float opacity
    #ifdef HAS_ROOF_COLOR
        #pragma maplibre: initialize highp vec4 roof_color
    #endif
    #ifdef HAS_ROOF_HEIGHT
        #pragma maplibre: initialize highp float roof_height
    #endif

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
        gl_Position = interpolateProjectionFor3D(posInTile, spherePos, elevation);
    #else
        gl_Position = u_projection_matrix * vec4(posInTile, elevation, 1.0);
    #endif

    #ifdef HAS_ROOF_COLOR
        vec4 surfaceColor = normal.z != 0.0 ? roof_color : color;
    #else
        vec4 surfaceColor = color;
    #endif

    // Relative luminance (how dark/bright is the surface color?)
    float colorvalue = surfaceColor.r * 0.2126 + surfaceColor.g * 0.7152 + surfaceColor.b * 0.0722;

    v_color = vec4(0.0, 0.0, 0.0, 1.0);

    // Add slight ambient lighting so no extrusions are totally black
    vec4 ambientlight = vec4(0.03, 0.03, 0.03, 1.0);
    surfaceColor += ambientlight;

    // Calculate cos(theta), where theta is the angle between surface normal and diffuse light ray
    #ifdef HAS_ROOFS
        vec3 normalForLighting = normalize(normal / 16384.0);
    #else
        vec3 normalForLighting = normal / 16384.0;
    #endif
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
    directional = mix((1.0 - u_lightintensity), max((1.0 - colorvalue + u_lightintensity), 1.0), directional);

    // Add gradient along z axis of side surfaces
    if (normal.z == 0.0) {
        // This avoids another branching statement, but multiplies by a constant of 0.84 if no vertical gradient,
        // and otherwise calculates the gradient based on base + height
        directional *= (
            (1.0 - u_vertical_gradient) +
            (u_vertical_gradient * clamp((t + gradient_base) * pow(gradient_height / 150.0, 0.5), mix(0.7, 0.98, 1.0 - u_lightintensity), 1.0)));
    }

    // Assign final color based on surface + ambient light color, diffuse light directional, and light color
    // with lower bounds adjusted to hue of light
    // so that shading is tinted with the complementary (opposite) color to the light color
    v_color.r += clamp(surfaceColor.r * directional * u_lightcolor.r, mix(0.0, 0.3, 1.0 - u_lightcolor.r), 1.0);
    v_color.g += clamp(surfaceColor.g * directional * u_lightcolor.g, mix(0.0, 0.3, 1.0 - u_lightcolor.g), 1.0);
    v_color.b += clamp(surfaceColor.b * directional * u_lightcolor.b, mix(0.0, 0.3, 1.0 - u_lightcolor.b), 1.0);
    v_color *= opacity;
}
