// @vitest-environment jsdom
import 'vitest-webgl-canvas-mock';
import {test} from 'vitest';
import {serialize, deserialize} from './web_worker_transfer.ts';

const coordinates: number[][] = [];
for (let i = 0; i < 5000; i++) {
    coordinates.push([8.5 + i * 1e-4, 47.3 + i * 5e-5]);
}
const geojson = {
    type: 'FeatureCollection',
    features: [{
        type: 'Feature',
        properties: {id: 'route', remaining: 12345.6},
        geometry: {type: 'LineString', coordinates},
    }],
};
const serialized = serialize(geojson);

test('serialize GeoJSON', async ({bench}) => {
    await bench.compare(
        bench('serialize', () => {
            serialize(geojson, []);
        }),
        bench('deserialize', () => {
            deserialize(serialized);
        }),
    );
});
