import {describe, expect, test, vi} from 'vitest';
import {WebGL2Context} from './context.ts';
import {WebGL2Texture} from './texture.ts';
import {AlphaImage, premultiplyAlpha, RGBAImage} from '../util/image.ts';
import {createNullGL} from '../util/test/null_gl.ts';

describe('WebGL2Texture', () => {
    test('keeps the alpha format when updating a texture', () => {
        const gl = createNullGL();
        const image = new AlphaImage({width: 2, height: 1});
        const texture = new WebGL2Context(gl).createTexture(image, 'alpha');

        texture.update(image);

        expect(gl.texSubImage2D).toHaveBeenCalledWith(gl.TEXTURE_2D, 0, 0, 0, 2, 1, gl.ALPHA, gl.UNSIGNED_BYTE, image.data);
    });

    test('allocates the video frame at its intrinsic size', () => {
        const gl = createNullGL();
        const video = document.createElement('video');
        Object.defineProperties(video, {videoWidth: {value: 640}, videoHeight: {value: 480}});

        const texture = new WebGL2Context(gl).createTexture(video, 'rgba');

        expect(texture.size).toEqual([640, 480]);
    });

    describe('glPixelStore state is reset after texture creation', () => {
        const testImage = new RGBAImage({
            width: 2,
            height: 1,
        }, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));

        function getContext(): WebGL2Context {
            return new WebGL2Context(createNullGL());
        }

        function expectPixelStoreState(context: WebGL2Context): void {
            expect(context.pixelStoreUnpack.current).toEqual(context.pixelStoreUnpack.default);
            expect(context.pixelStoreUnpackFlipY.current).toEqual(context.pixelStoreUnpackFlipY.default);
            expect(context.pixelStoreUnpackPremultiplyAlpha.current).toEqual(context.pixelStoreUnpackPremultiplyAlpha.default);
        }

        test('premultiply=false', () => {
            const context = getContext();
            // We test the Texture constructor's side effects
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const _texture = new WebGL2Texture(context, testImage, 'rgba', {premultiply: false});
            expectPixelStoreState(context);
        });

        test('premultiply=true', () => {
            const context = getContext();
            // We test the Texture constructor's side effects
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const _texture = new WebGL2Texture(context, testImage, 'rgba', {premultiply: true});
            expectPixelStoreState(context);
        });
    });

    test('bind restores handle after corruption (#2811)', () => {
        const gl = createNullGL();
        const context = new WebGL2Context(gl);
        const image = new RGBAImage({width: 2, height: 1}, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
        const texture = new WebGL2Texture(context, image, 'rgba');

        const originalHandle = texture.texture;
        texture.texture = gl.createTexture();

        texture.bind('linear', 'clamp-to-edge');
        expect(texture.texture).toBe(originalHandle);
    });

    test('RGBA texture recreates on resize via texStorage2D', () => {
        const gl = createNullGL();
        const context = new WebGL2Context(gl);
        const image1 = new RGBAImage({width: 2, height: 2}, new Uint8Array(2 * 2 * 4));
        const texture = new WebGL2Texture(context, image1, 'rgba');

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
        const context = new WebGL2Context(gl);
        const texture = new WebGL2Texture(context, new RGBAImage({width: 2, height: 2}, new Uint8Array(2 * 2 * 4)), 'rgba');
        texture.bind('linear', 'clamp-to-edge');

        texture.update(new RGBAImage({width: 4, height: 4}, new Uint8Array(4 * 4 * 4)));
        vi.mocked(gl.texParameteri).mockClear();
        texture.bind('linear', 'clamp-to-edge');

        // Same values as before, but on a new handle, so both have to be written again.
        expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    });

    test('bind keeps the minification filter when the texture has no mipmaps', () => {
        const gl = createNullGL();
        const texture = new WebGL2Context(gl).createTexture(new RGBAImage({width: 2, height: 2}), 'rgba');

        texture.bind('nearest', 'clamp-to-edge', {minFilter: 'linear', mipmapFilter: 'nearest'});

        expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    });

    test('bind updates only the min filter when the mipmap filter changes', () => {
        const gl = createNullGL();
        const context = new WebGL2Context(gl);
        const image = new RGBAImage({width: 2, height: 2}, new Uint8Array(2 * 2 * 4));
        const texture = new WebGL2Texture(context, image, 'rgba', {useMipmap: true});

        texture.bind('linear', 'clamp-to-edge');
        vi.mocked(gl.texParameteri).mockClear();

        texture.bind('linear', 'clamp-to-edge', {minFilter: 'linear', mipmapFilter: 'linear'});

        expect(gl.texParameteri).toHaveBeenCalledTimes(1);
        expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    });

    test('setAnisotropicFiltering turns the filtering on and off, writing to GL only when it changes', () => {
        const gl = createNullGL();
        const context = new WebGL2Context(gl);
        const texture = new WebGL2Texture(context, new RGBAImage({width: 2, height: 2}, new Uint8Array(2 * 2 * 4)), 'rgba', {useMipmap: true});
        const {TEXTURE_MAX_ANISOTROPY_EXT} = context.extTextureFilterAnisotropic;
        context.extTextureFilterAnisotropicMax = 16;

        texture.setAnisotropicFiltering(false);
        expect(gl.texParameterf).not.toHaveBeenCalled();

        texture.setAnisotropicFiltering(true);
        texture.setAnisotropicFiltering(true);
        expect(gl.texParameterf).toHaveBeenCalledTimes(1);
        expect(gl.texParameterf).toHaveBeenCalledWith(gl.TEXTURE_2D, TEXTURE_MAX_ANISOTROPY_EXT, 16);

        texture.setAnisotropicFiltering(false);
        expect(gl.texParameterf).toHaveBeenLastCalledWith(gl.TEXTURE_2D, TEXTURE_MAX_ANISOTROPY_EXT, 1);
    });

    test('generateMipmap rebuilds the chain of a mipmapped texture', () => {
        const gl = createNullGL();
        const texture = new WebGL2Texture(new WebGL2Context(gl), new RGBAImage({width: 2, height: 2}, new Uint8Array(2 * 2 * 4)), 'rgba', {useMipmap: true});
        vi.mocked(gl.generateMipmap).mockClear();

        texture.generateMipmap();

        expect(gl.generateMipmap).toHaveBeenCalledWith(gl.TEXTURE_2D);
    });

    test('an allocation without pixels leaves the mip chain to generateMipmap', () => {
        const gl = createNullGL();
        const texture = new WebGL2Texture(new WebGL2Context(gl), {width: 2, height: 2, data: null}, 'rgba', {useMipmap: true});

        expect(gl.generateMipmap).not.toHaveBeenCalled();

        texture.generateMipmap();

        expect(gl.generateMipmap).toHaveBeenCalledTimes(1);
    });

    test('generateMipmap does nothing for a texture created without mipmaps', () => {
        const gl = createNullGL();
        const texture = new WebGL2Texture(new WebGL2Context(gl), new RGBAImage({width: 2, height: 2}, new Uint8Array(2 * 2 * 4)), 'rgba');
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
