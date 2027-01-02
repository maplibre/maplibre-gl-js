const probeFragmentSource = `#version 300 es
precision mediump float;
out highp vec4 fragColor;
void main() { fragColor = vec4(1.0); }`;

/**
 * Compiles a minimal GLSL ES 3.00 fragment shader and returns the driver's info log when it fails, or `null` when it
 * compiles.
 *
 * Some drivers hand out a WebGL2 context but cannot compile any `#version 300 es` shader. The Adreno 5xx drivers on
 * Android 10 reject the version line with `"300" : integer overflow`. Every program the painter builds would then
 * fail, so the map could never draw. A lost context answers every query with 0, so it reports `null` here and is
 * left to the context loss handling.
 */
export function getGLSLES3CompileError(gl: WebGL2RenderingContext): string | null {
    const shader = gl.createShader(gl.FRAGMENT_SHADER);
    if (!shader || gl.isContextLost()) return null;
    gl.shaderSource(shader, probeFragmentSource);
    gl.compileShader(shader);
    let error: string | null = null;
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        error = gl.getShaderInfoLog(shader) || 'GLSL ES 3.00 shader failed to compile';
    }
    gl.deleteShader(shader);
    return error;
}
