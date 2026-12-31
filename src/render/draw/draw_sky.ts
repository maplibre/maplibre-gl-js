import {StencilMode} from '../../gfx/stencil_mode.ts';
import {DepthMode} from '../../gfx/depth_mode.ts';
import {CullFaceMode} from '../../gfx/cull_face_mode.ts';
import {skyUniformValues} from '../uniform_values/sky_uniform_values.ts';
import {atmosphereUniformValues} from '../uniform_values/atmosphere_uniform_values.ts';
import {getAtmosphereAltitudeBlend, getGlobeCenterInViewSpace, getGlobeRadiusPixels} from '../../geo/projection/globe_utils.ts';
import {mat4, vec3} from 'gl-matrix';
import {ColorMode} from '../../gfx/color_mode.ts';
import {sphericalToCartesian} from '../../util/util.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';

import type {FrameRenderContext} from '../frame_render_context.ts';
import type {LightPropsPossiblyEvaluated} from '../../style/light_properties.g.ts';
import type {Mesh} from '../mesh.ts';
import type {ProjectedCamera} from '../../camera/projected_camera.ts';

export function drawSky(mesh: Mesh, frameRenderContext: FrameRenderContext): void {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const {sky, pixelRatio} = frameRenderContext.data;

    const skyUniforms = skyUniformValues(sky, frameRenderContext.projectedCamera, pixelRatio);

    const depthMode = new DepthMode(gl.LEQUAL, DepthMode.ReadWrite, [0, 1]);
    const stencilMode = StencilMode.disabled;
    const colorMode = frameRenderContext.colorModeForRenderPass();
    const program = frameRenderContext.useProgram('sky');

    program.draw(context, gl.TRIANGLES, depthMode, stencilMode, colorMode,
        CullFaceMode.disabled, skyUniforms, null, undefined, 'sky', mesh.vertexBuffer,
        mesh.indexBuffer, mesh.segments);
}

function getSunPos(light: Readonly<LightPropsPossiblyEvaluated>, projectedCamera: ProjectedCamera): vec3 {
    const lightPos = sphericalToCartesian(light.position);
    vec3.negate(lightPos, lightPos);

    const lightMat = mat4.identity(new Float64Array(16));

    if (light.anchor === 'map') {
        mat4.rotateZ(lightMat, lightMat, projectedCamera.rollInRadians);
        mat4.rotateX(lightMat, lightMat, -projectedCamera.pitchInRadians);
        mat4.rotateZ(lightMat, lightMat, projectedCamera.bearingInRadians);
        mat4.rotateX(lightMat, lightMat, projectedCamera.center.lat * Math.PI / 180.0);
        mat4.rotateY(lightMat, lightMat, -projectedCamera.center.lng * Math.PI / 180.0);
    }

    vec3.transformMat4(lightPos, lightPos, lightMat);

    return lightPos;
}

export function drawAtmosphere(mesh: Mesh, frameRenderContext: FrameRenderContext): void {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const {sky, light} = frameRenderContext.data;
    const program = frameRenderContext.useProgram('atmosphere');
    const depthMode = new DepthMode(gl.LEQUAL, DepthMode.ReadOnly, [0, 1]);
    const projectedCamera = frameRenderContext.projectedCamera;

    const sunPos = getSunPos(light, projectedCamera);

    const projectionData = getCameraMath(projectedCamera).getProjectionData(projectedCamera, {overscaledTileID: null, applyGlobeMatrix: true, applyTerrainMatrix: true});
    const globeRadius = getGlobeRadiusPixels(projectedCamera.worldSize, projectedCamera.center.lat);
    const globePosition = getGlobeCenterInViewSpace(projectedCamera);
    const altitudeBlend = getAtmosphereAltitudeBlend(vec3.length(globePosition) - globeRadius, globeRadius);
    const atmosphereBlend = sky['atmosphere-blend'] * projectionData.projectionTransition * altitudeBlend;

    if (atmosphereBlend === 0) {
        // Don't draw anything if atmosphere is fully transparent
        return;
    }

    const uniformValues = atmosphereUniformValues(sunPos, atmosphereBlend, globePosition, globeRadius, projectedCamera.inverseProjectionMatrix);

    program.draw(context, gl.TRIANGLES, depthMode, StencilMode.disabled, ColorMode.screen, CullFaceMode.disabled, uniformValues, null, null, 'atmosphere', mesh.vertexBuffer, mesh.indexBuffer, mesh.segments);
}
