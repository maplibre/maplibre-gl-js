import {test} from 'vitest';
import {GeoJSONWorkerSource} from './geojson_worker_source.ts';
import {StyleLayerIndex} from '../style/style_layer_index.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {EXTENT} from '../data/extent.ts';
import {SubdivisionGranularitySetting} from '../render/subdivision_granularity_settings.ts';

import type {LoadGeoJSONParameters} from './geojson_worker_source.ts';
import type {GeoJSONSourceSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {WorkerTileParameters} from './worker_source.ts';
import type {IActor} from '../util/actor.ts';

const data: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: Array.from({length: 3000}, (_, i) => ({
        type: 'Feature',
        properties: {},
        geometry: {
            type: 'LineString',
            coordinates: Array.from({length: 40}, (_, j) => [
                (i % 60) * 0.01 + j * 0.002,
                51.3 + Math.floor(i / 60) * 0.008 + Math.sin(i + j / 3) * 0.004,
                500 + Math.cos(i + j / 3) * 100
            ])
        }
    }))
};

const layerIndex = new StyleLayerIndex([{id: 'line', type: 'line', source: 'source'}]);
const actor = {sendAsync: () => Promise.resolve({})} as unknown as IActor;
const tileParameters = {
    uid: '0',
    source: 'source',
    tileID: new OverscaledTileID(9, 0, 9, 256, 170),
    zoom: 9,
    tileSize: 512,
    pixelRatio: 1,
    subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision
} as unknown as WorkerTileParameters;

async function loadSource(heightMode: GeoJSONSourceSpecification['heightMode']): Promise<GeoJSONWorkerSource> {
    const source = new GeoJSONWorkerSource(actor, layerIndex, []);
    await source.loadData({source: 'source', data, heightMode, geojsonVtOptions: {extent: EXTENT}} as LoadGeoJSONParameters);
    return source;
}

const flat = await loadSource('none');
const raised = await loadSource('absolute');

test('GeoJSONWorkerSource', async ({bench}) => {
    await bench.compare(
        bench('loadTile, flat lines', async () => {
            await flat.loadTile(tileParameters);
        }),
        bench('loadTile, raised lines', async () => {
            await raised.loadTile(tileParameters);
        }),
    );
});
