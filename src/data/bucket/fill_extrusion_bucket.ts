import {FillExtrusionLayoutArray, PosArray} from '../array_types.g.ts';
import {members as layoutAttributes, centroidAttributes, roofAttributes} from './fill_extrusion_attributes.ts';
import {SegmentVector} from '../segment.ts';
import {ProgramConfigurationSet} from '../program_configuration.ts';
import {TriangleIndexArray} from '../index_array_type.ts';
import {DEFAULT_TILE_BUFFER} from '../extent_bounds.ts';

import type {
    Bucket,
    BucketParameters
} from '../bucket.ts';
import type {FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';
import type {Context} from '../../webgl/context.ts';
import type {IndexBuffer} from '../../webgl/index_buffer.ts';
import type {VertexBuffer} from '../../webgl/vertex_buffer.ts';
import type Point from '@mapbox/point-geometry';
import type {FeatureStates} from '../../source/source_state.ts';
import type {ImagePosition} from '../../render/image_atlas.ts';
import type {VectorTileLayerLike} from '@maplibre/vt-pbf';

export const EARCUT_MAX_RINGS = 500;

type CentroidAccumulator = {
    x: number;
    y: number;
    sampleCount: number;
};

export class FillExtrusionBucket implements Bucket {
    index: number;
    zoom: number;
    overscaling: number;
    tileBuffer: number;
    layers: FillExtrusionStyleLayer[];
    layerIds: string[];
    stateDependentLayers: FillExtrusionStyleLayer[];
    stateDependentLayerIds: string[];

    layoutVertexArray: FillExtrusionLayoutArray;
    layoutVertexBuffer: VertexBuffer;

    centroidVertexArray: PosArray;
    centroidVertexBuffer: VertexBuffer;

    roofVertexArray: PosArray | null;
    roofVertexBuffer: VertexBuffer | null;

    indexArray: TriangleIndexArray;
    indexBuffer: IndexBuffer;

    programConfigurations: ProgramConfigurationSet<FillExtrusionStyleLayer>;
    segments: SegmentVector;
    uploaded: boolean;
    usesRoofAttributes: boolean;

    constructor(options: BucketParameters<FillExtrusionStyleLayer>) {
        this.zoom = options.zoom;
        this.overscaling = options.overscaling;
        this.tileBuffer = options.tileBuffer ?? DEFAULT_TILE_BUFFER;
        this.layers = options.layers;
        this.layerIds = this.layers.map(layer => layer.id);
        this.index = options.index;

        this.layoutVertexArray = new FillExtrusionLayoutArray();
        this.centroidVertexArray = new PosArray();
        this.roofVertexArray = null;
        this.roofVertexBuffer = null;
        this.usesRoofAttributes = false;
        this.indexArray = new TriangleIndexArray();
        const mayDrawRoofs = options.layers[0].mayDrawPitchedRoofs();
        this.programConfigurations = new ProgramConfigurationSet(options.layers, options.zoom, (property, layer) => {
            if (property === 'fill-extrusion-roof-color') return layer.hasRoofColor();
            if (property === 'fill-extrusion-roof-height') return mayDrawRoofs;
            return true;
        });
        this.segments = new SegmentVector();
        this.stateDependentLayerIds = this.layers.filter((l) => l.isStateDependent()).map((l) => l.id);
    }

    update(states: FeatureStates, vtLayer: VectorTileLayerLike, imagePositions: {[_: string]: ImagePosition}): void {
        if (!this.stateDependentLayers.length) return;
        this.programConfigurations.updatePaintArrays(states, vtLayer, this.stateDependentLayers, {
            imagePositions
        });
    }

    isEmpty(): boolean {
        return this.layoutVertexArray.length === 0 && this.centroidVertexArray.length === 0;
    }

    uploadPending(): boolean {
        return !this.uploaded || this.programConfigurations.needsUpload;
    }

    upload(context: Context): void {
        if (!this.uploaded) {
            this.layoutVertexBuffer = context.createVertexBuffer(this.layoutVertexArray, layoutAttributes);
            this.centroidVertexBuffer = context.createVertexBuffer(this.centroidVertexArray, centroidAttributes.members, true);
            if (this.roofVertexArray) {
                this.roofVertexBuffer = context.createVertexBuffer(this.roofVertexArray, roofAttributes.members);
            }
            this.indexBuffer = context.createIndexBuffer(this.indexArray);
        }
        this.programConfigurations.upload(context);
        this.uploaded = true;
    }

    destroy(): void {
        if (!this.layoutVertexBuffer) return;
        this.layoutVertexBuffer.destroy();
        this.indexBuffer.destroy();
        this.programConfigurations.destroy();
        this.segments.destroy();
        this.centroidVertexBuffer.destroy();
        if (this.roofVertexBuffer) {
            this.roofVertexBuffer.destroy();
        }
    }
}

/**
 * The point, in tile coordinates, at which the terrain elevation that raises an extruded polygon is sampled: the
 * centroid of the vertices of the un-subdivided polygon, rounded down to whole tile units.
 * The renderer raises the whole polygon by the elevation at this point, so querying must use the same point.
 */
export function getFillExtrusionPolygonCentroid(polygon: Point[][]): {x: number; y: number} {
    const centroid: CentroidAccumulator = {x: 0, y: 0, sampleCount: 0};
    for (const ring of polygon) {
        if (ring.length === 0) {
            continue;
        }
        // Here we don't mind if a hole ring is entirely outside, unlike when generating geometry.
        accumulatePointsToCentroid(centroid, ring);
    }
    if (centroid.sampleCount === 0) {
        return {x: 0, y: 0};
    }
    return {
        x: Math.floor(centroid.x / centroid.sampleCount),
        y: Math.floor(centroid.y / centroid.sampleCount)
    };
}

/**
 * Accumulates geometry to centroid. Geometry can be either a polygon ring, a line string or a closed line string.
 * In case of a polygon ring or line ring, the last vertex is ignored if it is the same as the first vertex.
 */
function accumulatePointsToCentroid(centroid: CentroidAccumulator, geometry: Point[]): void {
    for (let i = 0; i < geometry.length; i++) {
        const p = geometry[i];

        if (i === geometry.length - 1 && geometry[0].x === p.x && geometry[0].y === p.y) {
            continue;
        }

        centroid.x += p.x;
        centroid.y += p.y;
        centroid.sampleCount++;
    }
}
