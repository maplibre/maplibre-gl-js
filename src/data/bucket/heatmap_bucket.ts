import {CircleLayoutArray, FillLayoutArray, HeatmapLineLayoutArray} from '../array_types.g.ts';
import {members as circleLayoutAttributes} from './circle_attributes.ts';
import {members as fillLayoutAttributes} from './fill_attributes.ts';
import {members as lineLayoutAttributes} from './heatmap_line_attributes.ts';
import {SegmentVector} from '../segment.ts';
import {ProgramConfigurationSet} from '../program_configuration.ts';
import {TriangleIndexArray} from '../index_array_type.ts';

import type {HeatmapStyleLayer} from '../../style/style_layer/heatmap_style_layer.ts';
import type {Bucket, BucketParameters} from '../bucket.ts';
import type {Context} from '../../webgl/context.ts';
import type {IndexBuffer} from '../../webgl/index_buffer.ts';
import type {VertexBuffer} from '../../webgl/vertex_buffer.ts';
import type {FeatureStates} from '../../source/source_state.ts';
import type {ImagePosition} from '../../render/image_atlas.ts';
import type {VectorTileLayerLike} from '@maplibre/vt-pbf';
import type {StructArray, StructArrayMember} from '../../util/struct_array.ts';

/**
 * The geometry of one kind of shape in a heatmap bucket, its points, its lines or its polygons:
 * triangles with their vertices, the GPU buffers they are uploaded to, and their paint attributes.
 */
export class HeatmapBuffers<LayoutArray extends StructArray> {
    layoutVertexArray: LayoutArray;
    layoutVertexBuffer: VertexBuffer;
    indexArray: TriangleIndexArray;
    indexBuffer: IndexBuffer;
    segments: SegmentVector;
    programConfigurations: ProgramConfigurationSet<HeatmapStyleLayer>;

    constructor(layoutVertexArray: LayoutArray, programConfigurations: ProgramConfigurationSet<HeatmapStyleLayer>) {
        this.layoutVertexArray = layoutVertexArray;
        this.indexArray = new TriangleIndexArray();
        this.segments = new SegmentVector();
        this.programConfigurations = programConfigurations;
    }

    isEmpty(): boolean {
        return this.layoutVertexArray.length === 0;
    }

    update(states: FeatureStates, vtLayer: VectorTileLayerLike, layers: HeatmapStyleLayer[], imagePositions: Record<string, ImagePosition>): void {
        this.programConfigurations.updatePaintArrays(states, vtLayer, layers, {imagePositions});
    }

    upload(context: Context, attributes: readonly StructArrayMember[]): void {
        if (this.isEmpty()) return;
        if (!this.layoutVertexBuffer) {
            this.layoutVertexBuffer = context.createVertexBuffer(this.layoutVertexArray, attributes);
            this.indexBuffer = context.createIndexBuffer(this.indexArray);
        }
        this.programConfigurations.upload(context);
    }

    destroy(): void {
        if (!this.layoutVertexBuffer) return;
        this.layoutVertexBuffer.destroy();
        this.indexBuffer.destroy();
        this.programConfigurations.destroy();
        this.segments.destroy();
    }
}

/**
 * @internal
 * The bucket of a `heatmap` layer, which `HeatmapBucketBuilder` fills on the worker.
 *
 * With `heatmap-geometry-mode: point`, every vertex of every feature is drawn as a point kernel.
 * With `line` and `polygon`, points are still drawn that way, but each segment of a line becomes a
 * quad whose shader integrates the kernel along the segment. With `line`, the rings of a polygon are
 * drawn as lines; with `polygon`, each polygon is triangulated so its coverage can be drawn and then
 * blurred by the kernel.
 */
export class HeatmapBucket implements Bucket {
    index: number;
    zoom: number;
    overscaling: number;
    layerIds: string[];
    layers: HeatmapStyleLayer[];
    stateDependentLayers: HeatmapStyleLayer[];
    stateDependentLayerIds: string[];
    uploaded: boolean;

    /** Each point, as a quad that its kernel is drawn over. */
    points: HeatmapBuffers<CircleLayoutArray>;
    /** Each segment of a line as a quad, with `line` and `polygon`. */
    lines: HeatmapBuffers<HeatmapLineLayoutArray>;
    /**
     * The triangles of each polygon, with `polygon`, whose paint arrays record the values of
     * `heatmap-radius` that pick the levels the polygons are blurred at.
     */
    fills: HeatmapBuffers<FillLayoutArray>;

    constructor(options: BucketParameters<HeatmapStyleLayer>) {
        this.zoom = options.zoom;
        this.overscaling = options.overscaling;
        this.layers = options.layers;
        this.layerIds = this.layers.map(layer => layer.id);
        this.index = options.index;
        this.stateDependentLayerIds = this.layers.filter(layer => layer.isStateDependent()).map(layer => layer.id);

        this.points = new HeatmapBuffers(new CircleLayoutArray(), new ProgramConfigurationSet(options.layers, options.zoom));
        this.lines = new HeatmapBuffers(new HeatmapLineLayoutArray(), new ProgramConfigurationSet(options.layers, options.zoom));
        this.fills = new HeatmapBuffers(new FillLayoutArray(), new ProgramConfigurationSet(options.layers, options.zoom, () => true, property => property === 'heatmap-radius'));
    }

    update(states: FeatureStates, vtLayer: VectorTileLayerLike, imagePositions: Record<string, ImagePosition>): void {
        if (!this.stateDependentLayers.length) return;
        this.points.update(states, vtLayer, this.stateDependentLayers, imagePositions);
        this.lines.update(states, vtLayer, this.stateDependentLayers, imagePositions);
        this.fills.update(states, vtLayer, this.stateDependentLayers, imagePositions);
    }

    isEmpty(): boolean {
        return this.points.isEmpty() && this.lines.isEmpty() && this.fills.isEmpty();
    }

    uploadPending(): boolean {
        return !this.uploaded ||
            this.points.programConfigurations.needsUpload ||
            this.lines.programConfigurations.needsUpload ||
            this.fills.programConfigurations.needsUpload;
    }

    upload(context: Context): void {
        this.points.upload(context, circleLayoutAttributes);
        this.lines.upload(context, lineLayoutAttributes);
        this.fills.upload(context, fillLayoutAttributes);
        this.uploaded = true;
    }

    destroy(): void {
        this.points.destroy();
        this.lines.destroy();
        this.fills.destroy();
    }
}
