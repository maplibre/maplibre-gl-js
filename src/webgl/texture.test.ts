import {describe, expect, test, vi} from 'vitest';
import {Context} from './context.ts';
import {Texture} from './texture.ts';
import {premultiplyAlpha, RGBAImage} from '../util/image.ts';
import {createNullGL} from '../util/test/null_gl.ts';

describe('Texture', () => {
    describe('glPixelStore state is reset after texture creation', () => {
        const testImage = new RGBAImage({
            width: 2,
            height: 1,
        }, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));

        function getContext(): Context {
            return new Context(createNullGL());
        }

        function expectPixelStoreState(context: Context): void {
            expect(context.pixelStoreUnpack.current).toEqual(context.pixelStoreUnpack.default);
            expect(context.pixelStoreUnpackFlipY.current).toEqual(context.pixelStoreUnpackFlipY.default);
            expect(context.pixelStoreUnpackPremultiplyAlpha.current).toEqual(context.pixelStoreUnpackPremultiplyAlpha.default);
        }

        test('premultiply=false', () => {
            const context = getContext();
            // We test the Texture constructor's side effects
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const _texture = new Texture(context, testImage, context.gl.RGBA, {premultiply: false});
            expectPixelStoreState(context);
        });

        test('premultiply=true', () => {
            const context = getContext();
            // We test the Texture constructor's side effects
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const _texture = new Texture(context, testImage, context.gl.RGBA, {premultiply: true});
            expectPixelStoreState(context);
        });
    });

    test('bind restores handle after corruption (#2811)', () => {
        const gl = createNullGL();
        const context = new Context(gl);
        const image = new RGBAImage({width: 2, height: 1}, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
        const texture = new Texture(context, image, gl.RGBA);

        const originalHandle = texture.texture;
        texture.texture = gl.createTexture();

        texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE);
        expect(texture.texture).toBe(originalHandle);
    });

    test('RGBA texture recreates on resize via texStorage2D', () => {
        const gl = createNullGL();
        const context = new Context(gl);
        const image1 = new RGBAImage({width: 2, height: 2}, new Uint8Array(2 * 2 * 4));
        const texture = new Texture(context, image1, gl.RGBA);

        const firstHandle = texture.texture;
        expect(texture.size).toEqual([2, 2]);

        const image2 = new RGBAImage({width: 4, height: 4}, new Uint8Array(4 * 4 * 4));
        texture.update(image2);

        expect(texture.size).toEqual([4, 4]);
        expect(texture.texture).not.toBe(firstHandle);
        expect(gl.deleteTexture).toHaveBeenCalled();
    });

    test('resizing re-applies filter and wrap to the new handle', () => {
        const gl = createNullGL();
        const context = new Context(gl);
        const texture = new Texture(context, new RGBAImage({width: 2, height: 2}, new Uint8Array(2 * 2 * 4)), gl.RGBA);
        texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE);

        texture.update(new RGBAImage({width: 4, height: 4}, new Uint8Array(4 * 4 * 4)));
        vi.mocked(gl.texParameteri).mockClear();
        texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE);

        // Same values as before, but on a new handle, so both have to be written again.
        expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    });

    test('bind writes the min filter on its own when only the min filter changes', () => {
        const gl = createNullGL();
        const context = new Context(gl);
        const image = new RGBAImage({width: 2, height: 2}, new Uint8Array(2 * 2 * 4));
        const texture = new Texture(context, image, gl.RGBA, {useMipmap: true});

        texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE);
        vi.mocked(gl.texParameteri).mockClear();

        texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_LINEAR);

        expect(gl.texParameteri).toHaveBeenCalledTimes(1);
        expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    });

    test('bind writes the anisotropy only when it is given and changes', () => {
        const gl = createNullGL();
        const context = new Context(gl);
        const texture = new Texture(context, new RGBAImage({width: 2, height: 2}, new Uint8Array(2 * 2 * 4)), gl.RGBA, {useMipmap: true});
        const anisotropy = context.extTextureFilterAnisotropic.TEXTURE_MAX_ANISOTROPY_EXT;

        // A new handle already has an anisotropy of 1.
        texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_NEAREST, 1);
        expect(gl.texParameterf).not.toHaveBeenCalled();

        texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_NEAREST, 16);
        texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_NEAREST, 16);
        texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_NEAREST);
        expect(gl.texParameterf).toHaveBeenCalledTimes(1);
        expect(gl.texParameterf).toHaveBeenCalledWith(gl.TEXTURE_2D, anisotropy, 16);

        texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_NEAREST, 1);
        expect(gl.texParameterf).toHaveBeenLastCalledWith(gl.TEXTURE_2D, anisotropy, 1);
    });

    test('generateMipmap rebuilds the chain of a mipmapped texture', () => {
        const gl = createNullGL();
        const texture = new Texture(new Context(gl), new RGBAImage({width: 2, height: 2}, new Uint8Array(2 * 2 * 4)), gl.RGBA, {useMipmap: true});
        vi.mocked(gl.generateMipmap).mockClear();

        texture.generateMipmap();

        expect(gl.generateMipmap).toHaveBeenCalledWith(gl.TEXTURE_2D);
    });

    test('an allocation without pixels leaves the mip chain to generateMipmap', () => {
        const gl = createNullGL();
        const texture = new Texture(new Context(gl), {width: 2, height: 2, data: null}, gl.RGBA, {useMipmap: true});

        expect(gl.generateMipmap).not.toHaveBeenCalled();

        texture.generateMipmap();

        expect(gl.generateMipmap).toHaveBeenCalledTimes(1);
    });

    test('generateMipmap does nothing for a texture created without mipmaps', () => {
        const gl = createNullGL();
        const texture = new Texture(new Context(gl), new RGBAImage({width: 2, height: 2}, new Uint8Array(2 * 2 * 4)), gl.RGBA);
        vi.mocked(gl.generateMipmap).mockClear();

        texture.generateMipmap();

        expect(gl.generateMipmap).not.toHaveBeenCalled();
    });

    test('premultiplyAlpha produces correct output', () => {
        // pixel: r=200, g=100, b=50, a=128 (half transparent)
        const data = new Uint8Array([200, 100, 50, 128]);
        const result = premultiplyAlpha(data);
        expect(result[0]).toBe(Math.round(200 * 128 / 255)); // 100
        expect(result[1]).toBe(Math.round(100 * 128 / 255)); // 50
        expect(result[2]).toBe(Math.round(50 * 128 / 255));  // 25
        expect(result[3]).toBe(128);
    });
});
