import {loadGeometry} from '../load_geometry.ts';
import {toEvaluationFeature} from '../evaluation_feature.ts';
import {isOutsideTile} from '../extent_bounds.ts';
import {EvaluationParameters} from '../../style/evaluation_parameters.ts';

import type {CircleGranularity} from '../../render/subdivision_granularity_settings.ts';
import type {VectorTileFeatureLike} from '@maplibre/vt-pbf';
import type {CanonicalTileID} from '../../tile/tile_id.ts';
import type {
    BucketBuilder,
    BucketFeature,
    BucketDependencyParameters,
    IndexedFeature,
    PopulateParameters
} from '../bucket.ts';
import type {CircleStyleLayer} from '../../style/style_layer/circle_style_layer.ts';
import type {HeatmapStyleLayer} from '../../style/style_layer/heatmap_style_layer.ts';
import type Point from '@mapbox/point-geometry';
import type {CircleBucket} from './circle_bucket.ts';

const VERTEX_MIN_VALUE = -32768; // -(2^15)

/** Symmetric vertex positions along each axis, packed into the three low bits of the circle center. */
const circleExtrudes: Record<CircleGranularity, readonly number[]> = {
    1: [0, 7],
    3: [0, 2, 5, 7],
    5: [0, 1, 3, 4, 6, 7],
    7: [0, 1, 2, 3, 4, 5, 6, 7]
};

// Extrude is in range 0..7, which will be mapped to -1..1 in the shader.
function addCircleVertex(layoutVertexArray, x, y, extrudeX, extrudeY) {
    // We pack circle position and extrude into range 0..65535, but vertices are stored as *signed* 16-bit integers, so we need to offset the number by 2^15.
    layoutVertexArray.emplaceBack(
        VERTEX_MIN_VALUE + (x * 8) + extrudeX,
        VERTEX_MIN_VALUE + (y * 8) + extrudeY);
}

/**
 * @internal
 * Builds a {@link CircleBucket} on the worker.
 */
export class CircleBucketBuilder<Layer extends CircleStyleLayer | HeatmapStyleLayer> implements BucketBuilder {
    readonly bucket: CircleBucket<Layer>;
    hasDependencies: boolean;

    constructor(bucket: CircleBucket<Layer>) {
        this.bucket = bucket;
        this.hasDependencies = false;
    }

    populate(features: IndexedFeature[], options: PopulateParameters, canonical: CanonicalTileID): void {
        const styleLayer = this.bucket.layers[0];
        const bucketFeatures: BucketFeature[] = [];
        let circleSortKey = null;
        let sortFeaturesByKey = false;

        // Heatmap circles are usually large (and map-pitch-aligned), tessellate them to allow curvature along the globe.
        let subdivide = styleLayer.type === 'heatmap';

        // Heatmap layers are handled in this bucket and have no evaluated properties, so we check our access
        if (styleLayer.type === 'circle') {
            const circleStyle = (styleLayer as CircleStyleLayer);
            circleSortKey = circleStyle.layout.get('circle-sort-key');
            sortFeaturesByKey = !circleSortKey.isConstant();

            // Circles that are "printed" onto the map surface should be tessellated to follow the globe's curvature.
            subdivide ||= circleStyle.paint.get('circle-pitch-alignment') === 'map';
        }

        const granularity = subdivide ? options.subdivisionGranularity.circle : 1;

        const globalProperties = new EvaluationParameters(this.bucket.zoom);
        const needGeometry = this.bucket.layers[0]._featureFilter.needGeometry;
        for (const {feature, id, index, sourceLayerIndex} of features) {
            const evaluationFeature = toEvaluationFeature(feature, needGeometry);

            if (!this.bucket.layers[0]._featureFilter.filter(globalProperties, evaluationFeature, canonical)) continue;

            const sortKey = sortFeaturesByKey ?
                circleSortKey.evaluate(evaluationFeature, {}, canonical) :
                undefined;

            const bucketFeature: BucketFeature = {
                id,
                properties: feature.properties,
                type: feature.type,
                sourceLayerIndex,
                index,
                geometry: needGeometry ? evaluationFeature.geometry : loadGeometry(feature),
                patterns: {},
                sortKey
            };

            if (!sortFeaturesByKey) {
                this.addBucketFeature(bucketFeature, feature, options, canonical, granularity);
                continue;
            }

            bucketFeatures.push(bucketFeature);
        }

        if (!sortFeaturesByKey) return;

        bucketFeatures.sort((a, b) => a.sortKey - b.sortKey);

        for (const bucketFeature of bucketFeatures) {
            this.addBucketFeature(bucketFeature, features[bucketFeature.index].feature, options, canonical, granularity);
        }
    }

    /**
     * Adds a feature to the bucket and to the feature index.
     *
     * Without a sort key, {@link populate} calls it as soon as a feature is read, so that its geometry can be
     * garbage collected without waiting for the rest of the layer.
     */
    private addBucketFeature(bucketFeature: BucketFeature, feature: VectorTileFeatureLike, options: PopulateParameters, canonical: CanonicalTileID, granularity: CircleGranularity): void {
        const {geometry, index, sourceLayerIndex} = bucketFeature;

        this.addFeature(bucketFeature, geometry, index, canonical, granularity);
        options.featureIndex.insert(feature, geometry, index, sourceLayerIndex, this.bucket.index);
    }

    addFeatures(_parameters: BucketDependencyParameters): void {}

    addFeature(feature: BucketFeature, geometry: Point[][], index: number, canonical: CanonicalTileID, granularity: CircleGranularity = 1): void {
        const extrudes = circleExtrudes[granularity];
        if (!extrudes) {
            throw new Error(`Invalid circle bucket granularity: ${granularity}; valid values are 1, 3, 5, 7.`);
        }

        const verticesPerAxis = extrudes.length;

        for (const ring of geometry) {
            for (const point of ring) {
                const vx = point.x;
                const vy = point.y;

                if (isOutsideTile(point)) {
                    continue;
                }

                const segment = this.bucket.segments.prepareSegment(verticesPerAxis * verticesPerAxis, this.bucket.layoutVertexArray, this.bucket.indexArray, feature.sortKey);
                const index = segment.vertexLength;

                for (let y = 0; y < verticesPerAxis; y++) {
                    for (let x = 0; x < verticesPerAxis; x++) {
                        addCircleVertex(this.bucket.layoutVertexArray, vx, vy, extrudes[x], extrudes[y]);
                    }
                }

                for (let y = 0; y < verticesPerAxis - 1; y++) {
                    for (let x = 0; x < verticesPerAxis - 1; x++) {
                        const lowerIndex = index + y * verticesPerAxis + x;
                        const upperIndex = index + (y + 1) * verticesPerAxis + x;
                        this.bucket.indexArray.emplaceBack(lowerIndex, upperIndex + 1, lowerIndex + 1);
                        this.bucket.indexArray.emplaceBack(lowerIndex, upperIndex, upperIndex + 1);
                    }
                }

                segment.vertexLength += verticesPerAxis * verticesPerAxis;
                segment.primitiveLength += (verticesPerAxis - 1) * (verticesPerAxis - 1) * 2;
            }
        }

        this.bucket.programConfigurations.populatePaintArrays(this.bucket.layoutVertexArray.length, feature, index, {imagePositions: {}, canonical});
    }
}
