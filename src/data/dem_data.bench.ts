import {test} from 'vitest';
import {DEMData} from './dem_data.ts';
import {RGBAImage} from '../util/image.ts';

function createHillsImage(dim: number): RGBAImage {
    const stride = dim + 4;
    const pixels = new Uint8Array(stride * stride * 4);
    for (let y = 0; y < stride; y++) {
        for (let x = 0; x < stride; x++) {
            const value = 34268 + 800 * Math.sin(x / 40) * Math.cos(y / 55);
            const index = (y * stride + x) * 4;
            pixels[index] = Math.floor(value / 256);
            pixels[index + 1] = Math.floor(value) % 256;
            pixels[index + 2] = Math.floor((value - Math.floor(value)) * 256);
            pixels[index + 3] = 255;
        }
    }
    return new RGBAImage({width: stride, height: stride}, pixels);
}

test('DEMData constructor', async ({bench}) => {
    const image = createHillsImage(512);
    await bench('512px terrarium tile', () => {
        return new DEMData('dem', image, 'terrarium');
    }).run();
});
