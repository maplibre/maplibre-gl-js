import {expect, test} from 'vitest';
import {fromVectorTileJs, GeoJSONWrapper} from '@maplibre/vt-pbf';
import {addProtocol, removeProtocol} from './protocol_crud.ts';
import {VectorTileWorkerSource} from './vector_tile_worker_source.ts';
import {StyleLayerIndex} from '../style/style_layer_index.ts';
import {CanonicalTileID, OverscaledTileID} from '../tile/tile_id.ts';
import {SubdivisionGranularitySetting} from '../render/subdivision_granularity_settings.ts';

import type {FillExtrusionBucket} from '../data/bucket/fill_extrusion_bucket.ts';
import type {RoofShape} from '../data/bucket/roof/roof_shapes.ts';
import type {WorkerTileParameters, WorkerTileWithData} from './worker_source.ts';
import type {IActor} from '../util/actor.ts';

function buildingTile(side?: 'west' | 'east'): ArrayBuffer {
    const features = Array.from({length: side ? 32 : 1024}, (_, id) => {
        const left = side === 'west' ? 3900 : side === 'east' ? -64 : 16 + id % 32 * 128;
        const right = side === 'west' ? 4160 : side === 'east' ? 196 : left + 85;
        const y = 16 + (side ? id : Math.floor(id / 32)) * 128;
        return {
            type: 3 as const, id, tags: {},
            geometry: [[[left, y], [right, y], [right, y + 55], [left, y + 55], [left, y]] as Array<[number, number]>],
        };
    });
    const building = new GeoJSONWrapper(features, {version: 2, extent: 4096});
    building.name = 'building';
    return fromVectorTileJs({layers: {building}}).slice().buffer;
}

function sourceFor(shape: RoofShape): VectorTileWorkerSource {
    const actor = {sendAsync: async () => ({url: 'roofbench://east'})} as IActor;
    return new VectorTileWorkerSource(actor, new StyleLayerIndex([{
        id: 'roofs', type: 'fill-extrusion', source: 'source', 'source-layer': 'building',
        layout: {'fill-extrusion-roof-shape': shape},
        paint: {'fill-extrusion-height': 20},
    }]), []);
}

function tileParams(name: string, overzoom = false): WorkerTileParameters {
    const zoom = overzoom ? 15 : 14;
    const request = {url: `roofbench://${name}`};
    return {
        source: 'source', uid: name, request, zoom,
        tileID: new OverscaledTileID(zoom, 0, zoom, overzoom ? 1 : 0, 0),
        subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision,
        overzoomParameters: overzoom ? {maxZoomTileID: new CanonicalTileID(14, 0, 0), overzoomRequest: request} : undefined,
    } as WorkerTileParameters;
}

test('VectorTileWorkerSource roofs (in-memory MVT)', async ({bench, onTestFinished}) => {
    const tiles: Record<string, ArrayBuffer> = {
        'roofbench://grid': buildingTile(),
        'roofbench://west': buildingTile('west'),
        'roofbench://east': buildingTile('east'),
    };
    const requests: string[] = [];
    addProtocol('roofbench', async ({url}) => {
        requests.push(url);
        return {data: tiles[url]};
    });
    onTestFinished(() => removeProtocol('roofbench'));

    const grid = tileParams('grid');
    for (const shape of ['flat', 'gabled', 'dome', 'round'] as const) {
        const source = sourceFor(shape);
        const {buckets, featureIndex} = await source.loadTile(grid) as WorkerTileWithData;
        const bucket = buckets[0] as FillExtrusionBucket;
        expect(featureIndex.featureIndexArray.length).toBe(1024);
        await bench(`${shape}: ${bucket.layoutVertexArray.length} vertices, ${bucket.indexArray.length} triangles`, async () => {
            await source.loadTile(grid);
            requests.length = 0;
        }).run();
    }

    const west = tileParams('west');
    const child = tileParams('west', true);
    const warm = sourceFor('hipped');
    const {actor, layerIndex} = warm;
    requests.length = 0;
    const loaded = await warm.loadTile(west) as WorkerTileWithData;
    expect(loaded.featureIndex.featureIndexArray.length).toBe(32);
    expect(requests).toEqual(['roofbench://west', 'roofbench://east']);
    requests.length = 0;
    await warm.reloadTile(west);
    expect(requests).toHaveLength(0);
    const sliced = await new VectorTileWorkerSource(actor, layerIndex, []).loadTile(child) as WorkerTileWithData;
    expect(sliced.featureIndex.featureIndexArray.length).toBe(17);
    expect(requests).toEqual(['roofbench://west', 'roofbench://east']);
    requests.length = 0;
    const bytes = tiles['roofbench://west'].byteLength + tiles['roofbench://east'].byteLength;
    await bench.compare(
        bench(`cold seam (32 buildings, 2 requests, ${bytes} bytes)`, async () => {
            await new VectorTileWorkerSource(actor, layerIndex, []).loadTile(west);
            requests.length = 0;
        }),
        bench('warm seam reload (0 requests)', async () => {
            await warm.reloadTile(west);
        }),
        bench('cold overzoomed seam', async () => {
            await new VectorTileWorkerSource(actor, layerIndex, []).loadTile(child);
            requests.length = 0;
        }),
    );
});
