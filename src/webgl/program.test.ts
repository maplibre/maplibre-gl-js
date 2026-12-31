import {describe, test, expect, beforeEach, vi} from 'vitest';
import {WebGL2Context} from './context.ts';
import {shaders} from '../shaders/shaders.ts';
import {createNullGL} from '../util/test/null_gl.ts';

describe('WebGL2Program', () => {
    const clippingMaskVariant = {
        name: 'clippingMask',
        programConfiguration: null,
        projectionShaderVariant: {name: 'mercator', define: '#define PROJECTION_MERCATOR', prelude: shaders.projectionMercator},
        showOverdrawInspector: false,
        useTerrain: false,
        defines: []
    };
    let gl: WebGL2RenderingContext;
    let context: WebGL2Context;

    beforeEach(() => {
        gl = createNullGL();
        context = new WebGL2Context(gl);
    });

    test('a dead GPU process is tolerated while isContextLost() still reports live (Chromium link failure, #8607)', () => {
        vi.mocked(gl.getProgramParameter).mockReturnValue(0);
        vi.mocked(gl.getShaderParameter).mockReturnValue(false);

        const program = context.createProgram(clippingMaskVariant);

        expect(program.failedToCreate).toBe(true);
    });

    test('a link failure on a live GPU still throws, with an empty info log included', () => {
        vi.mocked(gl.getProgramParameter).mockImplementation((_program, pname) => {
            if (pname === gl.LINK_STATUS) return false;
            if (pname === gl.ATTACHED_SHADERS) return 2;
            return true;
        });

        expect(() => context.createProgram(clippingMaskVariant)).toThrow('Program failed to link');
    });
});