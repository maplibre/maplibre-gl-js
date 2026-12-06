import {describe, test, expect} from 'vitest';
import {FillExtrusionStyleLayer} from './fill_extrusion_style_layer.ts';

import type {FillExtrusionLayerSpecification} from '@maplibre/maplibre-gl-style-spec';

function createLayer(layout: FillExtrusionLayerSpecification['layout'], paint: FillExtrusionLayerSpecification['paint']): FillExtrusionStyleLayer {
    return new FillExtrusionStyleLayer({id: 'buildings', type: 'fill-extrusion', source: 'source', layout, paint}, {});
}

describe('FillExtrusionStyleLayer', () => {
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
