import {describe, beforeEach, test, expect, vi} from 'vitest';
import {RTTPool} from './rtt_pool.ts';
import {Context} from './context.ts';
import {createNullGL} from '../util/test/null_gl.ts';

describe('RTTPool', () => {
    let context: Context;
    let pool: RTTPool;

    beforeEach(() => {
        context = new Context(createNullGL());
        pool = new RTTPool(context);
    });

    test('acquire creates on miss, recycles on hit', () => {
        const a = pool.acquire(256);
        expect(a.size).toBe(256);
        expect(a.texture).toBeTruthy();

        pool.release(a);
        expect(pool.acquire(256)).toBe(a);
    });

    test('acquire resizes pooled textures when sizes differ', () => {
        const a = pool.acquire(256);
        const texture = a.texture;
        pool.release(a);

        const b = pool.acquire(512);
        expect(b).toBe(a);
        expect(b.size).toBe(512);
        expect(b.texture).toBe(texture);
        expect(b.texture.size).toEqual([512, 512]);
    });

    test('bind lazily creates shared FBO and binds texture', () => {
        const gl = context.gl;
        expect(gl.createFramebuffer).not.toHaveBeenCalled();
        const obj = pool.acquire(256);
        pool.bind(obj);
        expect(gl.createFramebuffer).toHaveBeenCalledTimes(1);
        expect(gl.framebufferTexture2D).toHaveBeenCalledWith(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, obj.texture.texture, 0);
    });

    test('bind resizes shared depth-stencil when size changes', () => {
        const gl = context.gl;
        const a = pool.acquire(256);
        pool.bind(a);
        expect(gl.renderbufferStorage).toHaveBeenLastCalledWith(gl.RENDERBUFFER, gl.DEPTH_STENCIL, 256, 256);

        const b = pool.acquire(512);
        pool.bind(b);
        expect(gl.createRenderbuffer).toHaveBeenCalledTimes(1);
        expect(gl.renderbufferStorage).toHaveBeenLastCalledWith(gl.RENDERBUFFER, gl.DEPTH_STENCIL, 512, 512);
    });

    test('clear destroys the pooled textures and leaves the ones tiles hold', () => {
        const pooled = pool.acquire(256);
        const held = pool.acquire(256);
        vi.spyOn(pooled.texture, 'destroy');
        vi.spyOn(held.texture, 'destroy');
        pool.release(pooled);

        pool.clear();

        expect(pooled.texture.destroy).toHaveBeenCalledTimes(1);
        expect(held.texture.destroy).not.toHaveBeenCalled();
        expect(pool.acquire(256)).not.toBe(pooled);
    });

    test('destroy frees the pool and the shared FBO, and both come back on the next acquire', () => {
        const gl = context.gl;
        const obj = pool.acquire(256);
        vi.spyOn(obj.texture, 'destroy');
        pool.bind(obj);
        pool.release(obj);

        pool.destroy();

        expect(obj.texture.destroy).toHaveBeenCalledTimes(1);
        expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
        expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(1);
        expect(gl.deleteRenderbuffer).toHaveBeenCalledTimes(1);

        pool.bind(pool.acquire(256));
        expect(gl.createFramebuffer).toHaveBeenCalledTimes(2);
    });

    test('destroy cleans up every pooled texture', () => {
        const objs = [];
        for (let i = 0; i < 10; i++) {
            const obj = pool.acquire(128);
            vi.spyOn(obj.texture, 'destroy');
            objs.push(obj);
        }
        // Bind one to force shared FBO creation
        pool.bind(objs[0]);
        for (const obj of objs) pool.release(obj);

        pool.destroy();
        const destroyed = objs.filter(o => o.texture.destroy.mock.calls.length > 0).length;
        expect(destroyed).toBe(10);
        expect(context.gl.deleteFramebuffer).toHaveBeenCalledTimes(1);
    });
});
