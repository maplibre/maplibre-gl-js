import {CircleBucket} from './circle_bucket.ts';
import {CircleBucketBuilder} from './circle_bucket_builder.ts';
import {FillBucket} from './fill_bucket.ts';
import {FillBucketBuilder} from './fill_bucket_builder.ts';
import {FillExtrusionBucket} from './fill_extrusion_bucket.ts';
import {FillExtrusionBucketBuilder} from './fill_extrusion_bucket_builder.ts';
import {HeatmapBucket} from './heatmap_bucket.ts';
import {LineBucket} from './line_bucket.ts';
import {LineBucketBuilder} from './line_bucket_builder.ts';
import {SymbolBucket} from './symbol_bucket.ts';
import {SymbolBucketBuilder} from './symbol_bucket_builder.ts';

import type {BucketBuilder, BucketParameters} from '../bucket.ts';
import type {StyleLayer} from '../../style/style_layer.ts';
import type {WorkerStyleLayer, WorkerStyleLayerByType} from '../../style/create_worker_style_layer.ts';

/** StyleLayerIndex groups layers by type and layout, so the first layer identifies the whole family. */
function isFamily<T extends keyof WorkerStyleLayerByType>(
    parameters: BucketParameters<WorkerStyleLayer>,
    type: T
): parameters is BucketParameters<WorkerStyleLayerByType[T]> {
    return parameters.layers[0].type === type;
}

/** Creates the bucket and its builder for one family of layers on the worker. */
export function createBucketBuilder(parameters: BucketParameters<WorkerStyleLayer>): BucketBuilder {
    if (isFamily(parameters, 'circle')) return new CircleBucketBuilder(new CircleBucket(parameters));
    if (isFamily(parameters, 'fill')) return new FillBucketBuilder(new FillBucket(parameters));
    if (isFamily(parameters, 'fill-extrusion')) return new FillExtrusionBucketBuilder(new FillExtrusionBucket(parameters));
    if (isFamily(parameters, 'heatmap')) return new CircleBucketBuilder(new HeatmapBucket(parameters));
    if (isFamily(parameters, 'line')) return new LineBucketBuilder(new LineBucket(parameters));
    if (isFamily(parameters, 'symbol')) return new SymbolBucketBuilder(new SymbolBucket(parameters));

    const layer: StyleLayer = parameters.layers[0];
    const bucket = layer.createBucket(parameters);
    return {
        bucket,
        get hasDependencies() {
            return bucket.hasDependencies;
        },
        populate(features, options, canonical) {
            bucket.populate(features, options, canonical);
        },
        addFeatures(params) {
            bucket.addFeatures(params);
        }
    };
}
