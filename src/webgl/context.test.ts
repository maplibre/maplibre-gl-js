import {describe, expect, test} from 'vitest';
import {createNullGL} from '../util/test/null_gl.ts';
import {Context} from './context.ts';

describe('Context', () => {
    test('bindOffscreenTarget resizes both attachments without replacing the color texture', () => {
        const gl = createNullGL();
        const context = new Context(gl);
        const fbo = context.bindOffscreenTarget(null, {width: 64, height: 64});

        context.bindOffscreenTarget(fbo, {width: 128, height: 64});

        expect(gl.createTexture).toHaveBeenCalledTimes(1);
        expect(gl.texImage2D).toHaveBeenLastCalledWith(gl.TEXTURE_2D, 0, gl.RGBA, 128, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        expect(gl.renderbufferStorage).toHaveBeenLastCalledWith(gl.RENDERBUFFER, gl.DEPTH_STENCIL, 128, 64);

        fbo.destroy();
        expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
    });

    test('bindFramebufferCopy grows the texture only when the region no longer fits', () => {
        const gl = createNullGL();
        const context = new Context(gl);

        context.bindFramebufferCopy([0, 0, 32, 16]);
        context.bindFramebufferCopy([0, 0, 16, 32]);
        context.bindFramebufferCopy([1, 2, 24, 24]);

        expect(gl.createTexture).toHaveBeenCalledTimes(1);
        expect(gl.texImage2D).toHaveBeenCalledTimes(2);
        expect(gl.copyTexSubImage2D).toHaveBeenLastCalledWith(gl.TEXTURE_2D, 0, 0, 0, 1, 2, 24, 24);

        context.destroy();
        expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
    });
});
