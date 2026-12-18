import {describe, test, expect, vi} from 'vitest';
import Point from '@mapbox/point-geometry';
import {FillExtrusionStyleLayer} from './fill_extrusion_style_layer.ts';
import {EvaluationParameters} from '../evaluation_parameters.ts';
import {createTestCamera} from '../../util/test/util.ts';
import {CanonicalTileID, UnwrappedTileID} from '../../tile/tile_id.ts';
import {buildOutlineFrame} from '../../data/bucket/roof/roof_frame.ts';
import {EXTENT} from '../../data/extent.ts';

import type {FillExtrusionLayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {QueryIntersectsFeatureParams} from '../style_layer.ts';

function createLayer(layout: FillExtrusionLayerSpecification['layout'], paint: FillExtrusionLayerSpecification['paint']): FillExtrusionStyleLayer {
    return new FillExtrusionStyleLayer({id: 'buildings', type: 'fill-extrusion', source: 'source', layout, paint}, {});
}

function obliqueQuery(ring: Point[], y: number): QueryIntersectsFeatureParams {
    const {projectedCamera} = createTestCamera({width: 800, height: 600, zoom: 16, pitch: 45});
    return {
        queryGeometry: [new Point(800, y)],
        feature: {id: 1, type: 3, properties: {}, extent: EXTENT, loadGeometry: () => [ring]},
        featureState: {}, geometry: [ring], zoom: 16, projectedCamera, pixelsToTileUnits: 16,
        unwrappedTileID: new UnwrappedTileID(0, new CanonicalTileID(16, 32768, 32768)),
        getElevation: undefined,
    };
}

describe('FillExtrusionStyleLayer', () => {
    test('an oblique point above the eave misses a raised gable but hits the same roof at zero rise', () => {
        const layer = createLayer({'fill-extrusion-roof-shape': 'gabled', 'fill-extrusion-roof-direction': 0}, {
            'fill-extrusion-height': 20,
            'fill-extrusion-roof-height': ['case', ['boolean', ['feature-state', 'active'], false], 10, 0],
        });
        layer.recalculate(new EvaluationParameters(16), []);
        const ring = [new Point(400, 400), new Point(1800, 400), new Point(1800, 1000), new Point(400, 1000), new Point(400, 400)];
        const query = obliqueQuery(ring, 200);
        expect(layer.queryIntersectsFeature(query)).toBeGreaterThan(0);
        expect(layer.queryIntersectsFeature({...query, featureState: {active: true}})).toBe(false);
        expect(layer.queryIntersectsFeature({...obliqueQuery(ring, 350), featureState: {active: true}})).toBeGreaterThan(0);
    });

    test('samples terrain at the shared edge when querying a split roof', () => {
        const layer = createLayer({'fill-extrusion-roof-shape': 'hipped'}, {'fill-extrusion-height': 20});
        layer.recalculate(new EvaluationParameters(16), []);
        const ring = [new Point(-128, 400), new Point(1000, 400), new Point(1000, 1000), new Point(-128, 1000), new Point(-128, 400)];
        const roofFrame = buildOutlineFrame([new Point(-300, 400), new Point(-300, 1000), ring[1], ring[2]], undefined);
        const getElevation = vi.fn((x: number, y: number) => (x + y) / 100);
        const query = {...obliqueQuery(ring, 650), roofFrame, getElevation};
        expect(layer.queryIntersectsFeature(query)).toBeGreaterThan(0);
        expect(getElevation).toHaveBeenCalledWith(0, 700);
    });

    test('needs a relayout when the roof colour is set or unset, but not when it changes', () => {
        const layer = createLayer({}, {});

        expect(layer.setPaintProperty('fill-extrusion-roof-color', 'red')).toBe(true);
        expect(layer.setPaintProperty('fill-extrusion-roof-color', 'blue')).toBe(false);
        expect(layer.setPaintProperty('fill-extrusion-roof-color', undefined)).toBe(true);
    });

    test('needs a relayout when the roof height leaves or enters the positive range', () => {
        const layer = createLayer({'fill-extrusion-roof-shape': 'gabled'}, {});

        expect(layer.setPaintProperty('fill-extrusion-roof-height', 5)).toBe(true);
        expect(layer.setPaintProperty('fill-extrusion-roof-height', 8)).toBe(false);
        expect(layer.setPaintProperty('fill-extrusion-roof-height', 0)).toBe(true);
        expect(layer.setPaintProperty('fill-extrusion-roof-height', 3)).toBe(true);
        expect(layer.setPaintProperty('fill-extrusion-roof-height', undefined)).toBe(true);
    });

    test('needs no relayout for a roof height on a layer without roof shapes', () => {
        const layer = createLayer({}, {});

        expect(layer.setPaintProperty('fill-extrusion-roof-height', 5)).toBe(false);
    });
});
