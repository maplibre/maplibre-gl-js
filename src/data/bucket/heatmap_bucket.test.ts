import {describe, expect, test} from 'vitest';
import Point from '@mapbox/point-geometry';
import {createPopulateOptions} from '../../../test/unit/lib/tile.ts';
import {HeatmapBucket, clipRingToTile, clipSegmentToTile, closeRing} from './heatmap_bucket.ts';
import {HeatmapStyleLayer} from '../../style/style_layer/heatmap_style_layer.ts';
import {CanonicalTileID} from '../../tile/tile_id.ts';
import {EXTENT} from '../extent.ts';

import type {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import type {ZoomHistory} from '../../style/zoom_history.ts';
import type {BucketParameters, IndexedFeature} from '../bucket.ts';
import type {VectorTileFeatureLike} from '@maplibre/vt-pbf';

function createHeatmapBucket(mode: 'point' | 'line' | 'polygon'): HeatmapBucket {
    const layer = new HeatmapStyleLayer({id: 'heatmap', type: 'heatmap', source: 'source', layout: {'heatmap-geometry-mode': mode}}, {});
    layer.recalculate({zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters, []);
    return new HeatmapBucket({layers: [layer], zoom: 0, overscaling: 1, index: 0} as BucketParameters<HeatmapStyleLayer>);
}

/** Returns a feature of the given vector tile geometry type (1 point, 2 line, 3 polygon) in tile units. */
function createFeature(type: 1 | 2 | 3, rings: Array<Array<[number, number]>>): IndexedFeature {
    const feature = {
        type,
        properties: {},
        id: 0,
        extent: EXTENT,
        loadGeometry: () => rings.map(ring => ring.map(([x, y]) => new Point(x, y)))
    } as unknown as VectorTileFeatureLike;
    return {feature, id: 0, index: 0, sourceLayerIndex: 0};
}

function populate(bucket: HeatmapBucket, feature: IndexedFeature) {
    bucket.populate([feature], createPopulateOptions([]), new CanonicalTileID(10, 500, 500));
}

/** Returns the segments the line quads were built from, as `[x0, y0, x1, y1]`, once per quad. */
function lineSegments(bucket: HeatmapBucket): number[][] {
    const segments = [];
    const values = bucket.lineLayoutVertexArray.int16;
    for (let vertex = 0; vertex < bucket.lineLayoutVertexArray.length; vertex += 4) {
        segments.push(Array.from(values.subarray(vertex * 6, vertex * 6 + 4)));
    }
    return segments;
}

/** Returns the total area, in square tile units, of the triangles the polygons were cut into. */
function triangulatedArea(bucket: HeatmapBucket): number {
    const positions = bucket.fillLayoutVertexArray.int16;
    const indices = bucket.fillIndexArray.uint16;
    let area = 0;
    for (const segment of bucket.fillSegments.get()) {
        for (let i = segment.primitiveOffset * 3; i < (segment.primitiveOffset + segment.primitiveLength) * 3; i += 3) {
            const [a, b, c] = [0, 1, 2].map(k => (segment.vertexOffset + indices[i + k]) * 2);
            area += Math.abs((positions[b] - positions[a]) * (positions[c + 1] - positions[a + 1]) - (positions[c] - positions[a]) * (positions[b + 1] - positions[a + 1])) / 2;
        }
    }
    return area;
}

describe('clipSegmentToTile', () => {
    test('returns the part of a segment inside the tile', () => {
        const clipped = clipSegmentToTile(new Point(-100, 4096), new Point(EXTENT + 100, 4096));

        expect(clipped).toEqual([new Point(0, 4096), new Point(EXTENT, 4096)]);
    });

    test('returns null for a segment outside the tile', () => {
        expect(clipSegmentToTile(new Point(-200, 10), new Point(-100, 500))).toBeNull();
    });

    test('leaves a segment along the right or bottom edge to the tile beside it', () => {
        expect(clipSegmentToTile(new Point(EXTENT, 100), new Point(EXTENT, 300))).toBeNull();
        expect(clipSegmentToTile(new Point(100, EXTENT), new Point(300, EXTENT))).toBeNull();
    });

    test('keeps a segment along the left or top edge, which the tile beside it leaves out', () => {
        expect(clipSegmentToTile(new Point(0, 100), new Point(0, 300))).toEqual([new Point(0, 100), new Point(0, 300)]);
        expect(clipSegmentToTile(new Point(100, 0), new Point(300, 0))).toEqual([new Point(100, 0), new Point(300, 0)]);
    });

    test('keeps a segment that only touches the right edge', () => {
        expect(clipSegmentToTile(new Point(EXTENT - 100, 100), new Point(EXTENT, 300))).toEqual([new Point(EXTENT - 100, 100), new Point(EXTENT, 300)]);
    });
});

describe('clipRingToTile', () => {
    test('trims a ring larger than the tile to the tile square', () => {
        const ring = [new Point(-100, -100), new Point(EXTENT + 100, -100), new Point(EXTENT + 100, EXTENT + 100), new Point(-100, EXTENT + 100)];

        const clipped = clipRingToTile(ring);

        expect(clipped).toHaveLength(4);
        expect(clipped).toEqual(expect.arrayContaining([new Point(0, 0), new Point(EXTENT, 0), new Point(EXTENT, EXTENT), new Point(0, EXTENT)]));
    });

    test('returns an empty ring for a ring outside the tile', () => {
        expect(clipRingToTile([new Point(-300, 0), new Point(-100, 0), new Point(-100, 200)])).toEqual([]);
    });
});

describe('closeRing', () => {
    test('adds the first point to the end of an open ring', () => {
        expect(closeRing([new Point(0, 0), new Point(1, 0), new Point(1, 1)])).toEqual([new Point(0, 0), new Point(1, 0), new Point(1, 1), new Point(0, 0)]);
    });

    test('leaves a closed ring as it is', () => {
        const ring = [new Point(0, 0), new Point(1, 0), new Point(1, 1), new Point(0, 0)];

        expect(closeRing(ring)).toBe(ring);
    });
});

describe('HeatmapBucket', () => {
    test('draws every vertex of a line as a point with heatmap-geometry-mode: point', () => {
        const bucket = createHeatmapBucket('point');

        populate(bucket, createFeature(2, [[[100, 100], [200, 100], [200, 200]]]));

        expect(bucket.layoutVertexArray).toHaveLength(3 * 4);
        expect(bucket.lineLayoutVertexArray).toHaveLength(0);
    });

    test('draws one quad per segment of a line with heatmap-geometry-mode: line', () => {
        const bucket = createHeatmapBucket('line');

        populate(bucket, createFeature(2, [[[100, 100], [200, 100], [200, 200]]]));

        expect(lineSegments(bucket)).toEqual([[100, 100, 200, 100], [200, 100, 200, 200]]);
        expect(bucket.lineIndexArray).toHaveLength(4);
        expect(bucket.layoutVertexArray).toHaveLength(0);
    });

    test('clips a line to the tile, so that the tile beside it draws the rest', () => {
        const bucket = createHeatmapBucket('line');

        populate(bucket, createFeature(2, [[[-1000, 100], [300, 100]]]));

        expect(lineSegments(bucket)).toEqual([[0, 100, 300, 100]]);
    });

    test('draws every vertex of a polygon as a point with heatmap-geometry-mode: point', () => {
        const bucket = createHeatmapBucket('point');

        populate(bucket, createFeature(3, [[[100, 100], [200, 100], [200, 200], [100, 100]]]));

        expect(bucket.layoutVertexArray).toHaveLength(4 * 4);
        expect(bucket.lineLayoutVertexArray).toHaveLength(0);
        expect(bucket.fillLayoutVertexArray).toHaveLength(0);
    });

    test('draws the rings of a polygon as lines with heatmap-geometry-mode: line', () => {
        const bucket = createHeatmapBucket('line');
        const outer: Array<[number, number]> = [[100, 100], [400, 100], [400, 400], [100, 400], [100, 100]];
        const hole: Array<[number, number]> = [[200, 200], [200, 300], [300, 300], [200, 200]];

        populate(bucket, createFeature(3, [outer, hole]));

        expect(lineSegments(bucket)).toEqual([
            [100, 100, 400, 100], [400, 100, 400, 400], [400, 400, 100, 400], [100, 400, 100, 100],
            [200, 200, 200, 300], [200, 300, 300, 300], [300, 300, 200, 200]
        ]);
        expect(bucket.fillLayoutVertexArray).toHaveLength(0);
        expect(bucket.layoutVertexArray).toHaveLength(0);
    });

    test('closes a polygon ring that does not end at its first point with heatmap-geometry-mode: line', () => {
        const bucket = createHeatmapBucket('line');

        populate(bucket, createFeature(3, [[[100, 100], [200, 100], [200, 200]]]));

        expect(lineSegments(bucket)).toEqual([[100, 100, 200, 100], [200, 100, 200, 200], [200, 200, 100, 100]]);
    });

    test('draws only the part of a polygon outline inside the tile with heatmap-geometry-mode: line', () => {
        const bucket = createHeatmapBucket('line');

        populate(bucket, createFeature(3, [[[-100, 100], [200, 100], [200, 200], [-100, 200], [-100, 100]]]));

        expect(lineSegments(bucket)).toEqual([[0, 100, 200, 100], [200, 100, 200, 200], [200, 200, 0, 200]]);
    });

    test('draws lines the same with heatmap-geometry-mode: polygon as with line', () => {
        const bucket = createHeatmapBucket('polygon');

        populate(bucket, createFeature(2, [[[100, 100], [200, 100], [200, 200]]]));

        expect(lineSegments(bucket)).toEqual([[100, 100, 200, 100], [200, 100, 200, 200]]);
        expect(bucket.fillLayoutVertexArray).toHaveLength(0);
    });

    test('triangulates the part of a polygon inside the tile with heatmap-geometry-mode: polygon', () => {
        const bucket = createHeatmapBucket('polygon');

        populate(bucket, createFeature(3, [[[-100, -100], [300, -100], [300, 300], [-100, 300], [-100, -100]]]));

        const coordinates = Array.from(bucket.fillLayoutVertexArray.int16);
        expect(bucket.fillIndexArray.length).toBeGreaterThan(0);
        expect(Math.min(...coordinates)).toBe(0);
        expect(Math.max(...coordinates)).toBe(300);
        expect(bucket.layoutVertexArray).toHaveLength(0);
    });

    test('leaves a hole that crosses the tile edge empty', () => {
        const bucket = createHeatmapBucket('polygon');
        const outer: Array<[number, number]> = [[-100, -100], [300, -100], [300, 300], [-100, 300], [-100, -100]];
        const hole: Array<[number, number]> = [[-50, 100], [-50, 200], [50, 200], [50, 100], [-50, 100]];

        populate(bucket, createFeature(3, [outer, hole]));

        expect(triangulatedArea(bucket)).toBe(300 * 300 - 50 * 100);
    });

    test('still draws a point as a kernel with heatmap-geometry-mode: polygon', () => {
        const bucket = createHeatmapBucket('polygon');

        populate(bucket, createFeature(1, [[[100, 100]]]));

        expect(bucket.layoutVertexArray).toHaveLength(4);
        expect(bucket.lineLayoutVertexArray).toHaveLength(0);
        expect(bucket.fillLayoutVertexArray).toHaveLength(0);
    });
});
