/**
 * Thrown by the `Map` constructor when a GPU rendering context cannot be created or cannot compile GLSL ES 3.00
 * shaders, or fired via the map's `error` event when recreating the context after a `webglcontextrestored` fails.
 *
 * Carries the canvas attributes that were requested and, when there is one, the originating
 * `webglcontextcreationerror` `statusMessage` or the shader compiler's info log.
 * Consumers can branch on `instanceof GPUInitializationError` and inspect the cause programmatically.
 * @see https://wiki.openstreetmap.org/wiki/This_map_requires_WebGL
 */
export class GPUInitializationError extends Error {
    readonly requestedAttributes: WebGLContextAttributes;
    readonly statusMessage: string | null;

    constructor(requestedAttributes: WebGLContextAttributes, creationEvent: Pick<WebGLContextEvent, 'statusMessage'> | null) {
        super('WebGL2 is required to display this map. We are sorry, but it seems that your browser does not support WebGL2, a technology for rendering 3D graphics on the web. Read more on https://wiki.openstreetmap.org/wiki/This_map_requires_WebGL');
        this.name = 'GPUInitializationError';
        this.requestedAttributes = requestedAttributes;
        this.statusMessage = creationEvent?.statusMessage ?? null;
    }
}
