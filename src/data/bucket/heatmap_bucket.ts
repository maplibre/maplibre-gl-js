import {CircleLayoutArray, FillLayoutArray, HeatmapLineLayoutArray} from '../array_types.g.ts';
import {members as circleLayoutAttributes} from './circle_attributes.ts';
import {members as fillLayoutAttributes} from './fill_attributes.ts';
import {members as lineLayoutAttributes} from './heatmap_line_attributes.ts';
import {SegmentVector} from '../segment.ts';
import {ProgramConfigurationSet} from '../program_configuration.ts';
import {TriangleIndexArray} from '../index_array_type.ts';
import {clamp} from '../../util/util.ts';

import type {HeatmapStyleLayer} from '../../style/style_layer/heatmap_style_layer.ts';
import type {Bucket, BucketParameters} from '../bucket.ts';
import type {ValueRecorder} from '../program_configuration.ts';
import type {Context} from '../../webgl/context.ts';
import type {IndexBuffer} from '../../webgl/index_buffer.ts';
import type {VertexBuffer} from '../../webgl/vertex_buffer.ts';
import type {FeatureStates} from '../../source/source_state.ts';
import type {ImagePosition} from '../../render/image_atlas.ts';
import type {VectorTileLayerLike} from '@maplibre/vt-pbf';
import type {StructArray, StructArrayMember} from '../../util/struct_array.ts';

/**
 * How many levels there are to each doubling of a radius in `PolygonRadii`: level `k` is the radius
 * `2 ** (k / RADIUS_LEVELS_PER_DOUBLING)` px, so level 0 is 1 px. Heatmap polygons are blurred at
 * these levels unless their radii call for more blurs than a frame draws, and a radius between two
 * levels is drawn as a mix of the blurs at both, which is close to a blur at the radius itself when
 * the levels are this close together.
 */
export const RADIUS_LEVELS_PER_DOUBLING = 2;

/** The highest level `PolygonRadii` records a radius at; a larger radius is recorded at this one. */
const MAX_RADIUS_LEVEL = 30;

/**
 * The values of `heatmap-radius` that a layer's polygons in one bucket are drawn with. A
 * feature-state update adds its radii to those already recorded and takes none away, so until the
 * bucket is built again they cover every radius a polygon has had.
 */
export class PolygonRadii implements ValueRecorder {
    /** The smallest radius, or `Infinity` before any. */
    min: number = Infinity;
    /** The largest radius, or `-Infinity` before any. */
    max: number = -Infinity;
    /**
     * The levels of the radii, as a bitmask with bit `k` for level `k`: for each radius, the level
     * just below it and the one just above, which are one and the same when it lies on a level. A
     * radius under 1 px counts as 1 px.
     */
    levels: number = 0;

    record(a: number, b: number): void {
        this.min = Math.min(this.min, a, b);
        this.max = Math.max(this.max, a, b);
        const first = radiusLevel(Math.min(a, b));
        const last = radiusLevel(Math.max(a, b));
        for (let level = Math.floor(first); level <= Math.ceil(last); level++) {
            this.levels |= 1 << level;
        }
    }
}

/** Returns `radius` as a level of `RADIUS_LEVELS_PER_DOUBLING` to each doubling, between 0 and `MAX_RADIUS_LEVEL`. */
function radiusLevel(radius: number): number {
    return clamp(RADIUS_LEVELS_PER_DOUBLING * Math.log2(Math.max(radius, 1)), 0, MAX_RADIUS_LEVEL);
}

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
    /** The triangles of each polygon, with `polygon`, whose radii are recorded for `polygonRadii`. */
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
        this.fills = new HeatmapBuffers(new FillLayoutArray(), new ProgramConfigurationSet(options.layers, options.zoom, () => true,
            property => property === 'heatmap-radius' ? new PolygonRadii() : null));
    }

    /** Returns the radii that the polygons of the layer `layerId` are drawn with. */
    polygonRadii(layerId: string): PolygonRadii {
        return this.fills.programConfigurations.get(layerId).getValueRecorder('heatmap-radius') as PolygonRadii;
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
