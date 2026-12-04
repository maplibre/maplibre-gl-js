import {assert, describe, test, expect} from 'vitest';
import {Color} from '@maplibre/maplibre-gl-style-spec';
import {EvaluationParameters} from '../evaluation_parameters.ts';
import {getIntersectionDistance, Point3D} from './fill_extrusion_style_layer.ts';
import {FillStyleLayer} from './fill_style_layer.ts';

import type {FillLayerSpecification} from '@maplibre/maplibre-gl-style-spec';

function createFillLayer(paint: FillLayerSpecification['paint']): FillStyleLayer {
    const layer = new FillStyleLayer({id: 'fill', type: 'fill', source: 'geojson', paint}, {});
    layer.recalculate(new EvaluationParameters(0), []);
    return layer;
}

describe('FillStyleLayer', () => {
    test('uses the fill color until the outline color is set in feature state', () => {
        const layer = createFillLayer({'fill-color': 'red', 'fill-outline-color': ['feature-state', 'outline-color']});
        const outline = layer.paint.get('fill-outline-color');
        const feature = {type: 'Polygon', properties: {}} as const;

        expect(outline.value).toMatchObject({isStateDependent: true});
        expect(outline.evaluate(feature, {})).toEqual(Color.parse('red'));
        expect(outline.evaluate(feature, {'outline-color': 'blue'})).toEqual(Color.parse('blue'));
    });

    test('uses the fill color when the outline property is missing', () => {
        const layer = createFillLayer({'fill-color': 'red', 'fill-outline-color': ['get', 'missing']});

        expect(layer.paint.get('fill-outline-color').evaluate({type: 'Polygon', properties: {}}, {})).toEqual(Color.parse('red'));
    });

    test('uses the fill color of each feature as its outline fallback', () => {
        const layer = createFillLayer({'fill-color': ['get', 'fill'], 'fill-outline-color': ['get', 'outline']});
        const outline = layer.paint.get('fill-outline-color');

        expect(outline.evaluate({type: 'Polygon', properties: {fill: 'red'}}, {})).toEqual(Color.parse('red'));
        expect(outline.evaluate({type: 'Polygon', properties: {fill: 'green'}}, {})).toEqual(Color.parse('green'));
    });

    test('preserves the color and zoom interpolation of an outline with a defined color', () => {
        const layer = createFillLayer({
            'fill-color': 'red',
            'fill-outline-color': ['interpolate', ['linear'], ['zoom'], 0, ['to-color', ['get', 'outline'], 'blue'], 2, 'green']
        });
        const outline = layer.paint.get('fill-outline-color');

        expect(outline.evaluate({type: 'Polygon', properties: {}}, {})).toEqual(Color.parse('blue'));
        assert(outline.value.kind === 'composite');
        expect(outline.value.zoomStops).toEqual([0, 2]);
        expect(outline.value.interpolationFactor(0.5, 0, 2)).toBe(0.25);
    });

    test('marks the outline as state dependent when its fill fallback uses feature state', () => {
        const layer = createFillLayer({'fill-color': ['feature-state', 'fill'], 'fill-outline-color': ['get', 'outline']});
        const outline = layer.paint.get('fill-outline-color');

        expect(outline.value).toMatchObject({isStateDependent: true});
        expect(outline.evaluate({type: 'Polygon', properties: {}}, {fill: 'green'})).toEqual(Color.parse('green'));
    });
});

describe('getIntersectionDistance', () => {
    const queryPoint = [new Point3D(100, 100)];
    const z = 3;
    const a = new Point3D(100, -90);
    const b = new Point3D(110, 110);
    const c = new Point3D(-110, 110);
    a.z = z;
    b.z = z;
    c.z = z;

    test('one point', () => {
        const projectedFace = [a, a];
        expect(getIntersectionDistance(queryPoint, projectedFace)).toBe(Infinity);
    });

    test('two points', () => {
        const projectedFace = [a, b, a];
        expect(getIntersectionDistance(queryPoint, projectedFace)).toBe(Infinity);
    });

    test('two points coincident', () => {
        const projectedFace = [a, a, a, b, b, b, b, a];
        expect(getIntersectionDistance(queryPoint, projectedFace)).toBe(Infinity);
    });

    test('three points', () => {
        const projectedFace = [a, b, c, a];
        expect(getIntersectionDistance(queryPoint, projectedFace)).toBe(z);
    });

    test('three points coincident points', () => {
        const projectedFace = [a, a, b, b, b, c, c, a];
        expect(getIntersectionDistance(queryPoint, projectedFace)).toBe(z);
    });
});
