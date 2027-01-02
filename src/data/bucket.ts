import {register} from '../util/web_worker_transfer.ts';
import {CircleBucket} from './bucket/circle_bucket.ts';
import {FillBucket} from './bucket/fill_bucket.ts';
import {FillExtrusionBucket} from './bucket/fill_extrusion_bucket.ts';
import {HeatmapBucket, HeatmapBuffers, PolygonRadii} from './bucket/heatmap_bucket.ts';
import {LineBucket} from './bucket/line_bucket.ts';
import {SymbolBucket} from './bucket/symbol_bucket.ts';

import type {CollisionBoxArray} from './array_types.g.ts';
import type {Style} from '../style/style.ts';
import type {TypedStyleLayer} from '../style/style_layer/typed_style_layer.ts';
import type {FeatureIndex} from './feature_index.ts';
import type {Context} from '../render/context.ts';
import type {FeatureStates} from '../source/source_state.ts';
import type {ImagePosition} from '../render/image_atlas.ts';
import type {CanonicalTileID} from '../tile/tile_id.ts';
import type Point from '@mapbox/point-geometry';
import type {SubdivisionGranularitySetting} from '../render/subdivision_granularity_settings.ts';
import type {DashEntry} from '../render/line_atlas.ts';
import type {Feature as StyleFeature, GeoJSONSourceSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {VectorTileFeatureLike, VectorTileLayerLike} from '@maplibre/vt-pbf';
import type {VectorTileFeatureView} from '@maplibre/geojson-vt';
import type {GetImagesResponse} from '../util/actor_messages.ts';
import type {GlyphPositions} from '../render/glyph_atlas.ts';
import type {GlyphMap} from '../style/style_glyph.ts';

register('CircleBucket', CircleBucket, {omit: ['layers']});
register('FillBucket', FillBucket, {omit: ['layers']});
register('FillExtrusionBucket', FillExtrusionBucket, {omit: ['layers']});
register('HeatmapBuffers', HeatmapBuffers);
register('PolygonRadii', PolygonRadii);
register('HeatmapBucket', HeatmapBucket, {omit: ['layers']});
register('LineBucket', LineBucket, {omit: ['layers']});
register('SymbolBucket', SymbolBucket, {
    omit: ['layers', 'collisionBoxArray', 'features', 'compareText']
});

export {CircleBucket, FillBucket, FillExtrusionBucket, HeatmapBucket, LineBucket, SymbolBucket};

export type BucketParameters<Layer extends TypedStyleLayer> = {
    index: number;
    layers: Layer[];
    zoom: number;
    pixelRatio: number;
    overscaling: number;
    collisionBoxArray: CollisionBoxArray;
    sourceLayerIndex: number;
    sourceID: string;
    heightMode?: GeoJSONSourceSpecification['heightMode'];
};

export type PopulateParameters = {
    featureIndex: FeatureIndex;
    iconDependencies: Record<string, boolean>;
    patternDependencies: Record<string, boolean>;
    /**
     * The glyphs each fontstack is asked for, keyed by grapheme cluster: usually a single character,
     * but sometimes a letter with the marks written on it, which no single codepoint stands for.
     * Glyphs are requested separately for each variant.
     * @example
     * ```json
     * {"SomeFontName": {"default": {"a": true, "b": true}}}
     * ```
     */
    glyphDependencies: Record<string, Record<string, Record<string, boolean>>>;
    dashDependencies: Record<string, {round: boolean; dasharray: number[]}>;
    availableImages: string[];
    subdivisionGranularity: SubdivisionGranularitySetting;
};

/**
 * The asynchronously loaded tile content a bucket may need to finalize its
 * features. Every image, glyph, and dash entry referenced by the bucket's
 * layers arrives here after the worker has fetched it; pattern maps belong to
 * fill, fill-extrusion, and line buckets, icon maps and glyph maps to symbol
 * buckets.
 */
export type BucketDependencyParameters = {
    options: PopulateParameters;
    canonical: CanonicalTileID;
    glyphMap: GlyphMap;
    glyphPositions: GlyphPositions;
    iconMap: GetImagesResponse;
    iconPositions: Record<string, ImagePosition>;
    patternMap: GetImagesResponse;
    patternPositions: Record<string, ImagePosition>;
    dashPositions: Record<string, DashEntry>;
    showCollisionBoxes: boolean;
};

export type IndexedFeature = {
    feature: VectorTileFeatureLike | VectorTileFeatureView;
    id: number | string;
    index: number;
    sourceLayerIndex: number;
};

export type BucketFeature = {
    index: number;
    sourceLayerIndex: number;
    geometry: Point[][];
    /** The height of each point of `geometry`, in meters, when its tile layer has a height mode. */
    heights?: number[][];
    properties: any;
    type: 0 | 1 | 2 | 3;
    id?: any;
    readonly patterns: {
        [_: string]: {
            'min': string;
            'mid': string;
            'max': string;
        };
    };
    readonly dashes?: NonNullable<StyleFeature['dashes']>;
    sortKey?: number;
};

/**
 * @hidden
 * The geometry and paint attributes shared by a family of layers in one tile.
 * A {@link BucketBuilder} fills the bucket on the worker. The main thread receives
 * the bucket, reconnects its layers by id and uploads its arrays to the GPU.
 */
export interface Bucket {
    layerIds: string[];
    readonly layers: any[];
    readonly stateDependentLayers: any[];
    readonly stateDependentLayerIds: string[];
    update(states: FeatureStates, vtLayer: VectorTileLayerLike, imagePositions: {[_: string]: ImagePosition}, dashPositions: Record<string, DashEntry>): void;
    isEmpty(): boolean;
    upload(context: Context): void;
    uploadPending(): boolean;
    /**
     * Release the WebGL resources associated with the buffers. Note that because
     * buckets are shared between layers having the same layout properties, they
     * must be destroyed in groups (all buckets for a tile, or all symbol buckets).
     */
    destroy(): void;
}

/**
 * @hidden
 * Builds a {@link Bucket} from the features of a vector tile, on a worker thread.
 */
export interface BucketBuilder {
    /** Whether build needs the glyphs, images or dashes requested during populate. */
    readonly hasDependencies: boolean;
    populate(features: IndexedFeature[], options: PopulateParameters, canonical: CanonicalTileID): void;
    /** Finishes any deferred work and returns the bucket for transfer to the main thread. */
    build(dependencies?: BucketDependencyParameters): Bucket;
}

export function deserialize(input: Bucket[], style: Style): {[_: string]: Bucket} {
    const output = {};

    // Guard against the case where the map's style has been set to null while
    // this bucket has been parsing.
    if (!style) return output;

    for (const bucket of input) {
        const layers = bucket.layerIds
            .map((id) => style.getLayer(id))
            .filter(Boolean);

        if (layers.length === 0) {
            continue;
        }

        // look up StyleLayer objects from layer ids (since we don't
        // want to waste time serializing/copying them from the worker)
        (bucket as any).layers = layers;
        if (bucket.stateDependentLayerIds) {
            (bucket as any).stateDependentLayers = bucket.stateDependentLayerIds.map((lId) => layers.filter((l) => l.id === lId)[0]).filter(Boolean);
        }
        for (const layer of layers) {
            output[layer.id] = bucket;
        }
    }

    return output;
}
