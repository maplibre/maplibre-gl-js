import {polygonIntersectsMultiPolygon} from '../../util/intersection_tests.ts';
import {translateDistance, translate} from '../query_utils.ts';
import {FillStyleLayerBase} from './fill_style_layer_base.ts';

import type {StyleLayer, QueryIntersectsFeatureParams} from '../style_layer.ts';

export const isFillStyleLayer = (layer: StyleLayer): layer is FillStyleLayer => layer instanceof FillStyleLayer;

export class FillStyleLayer extends FillStyleLayerBase {
    /** Rebuilds the tiles when `fill-rounded-corner-distance` changes, since the bucket rounds the geometry by it. */
    override _paintPropertyRequiresRelayout(name: string): boolean {
        return name === 'fill-rounded-corner-distance';
    }

    queryRadius(): number {
        return translateDistance(this.paint.get('fill-translate'));
    }

    queryIntersectsFeature({
        queryGeometry,
        geometry,
        projectedCamera,
        pixelsToTileUnits}: QueryIntersectsFeatureParams
    ): boolean {
        const translatedPolygon = translate(queryGeometry,
            this.paint.get('fill-translate'),
            this.paint.get('fill-translate-anchor'),
            -projectedCamera.bearingInRadians, pixelsToTileUnits);
        return polygonIntersectsMultiPolygon(translatedPolygon, geometry);
    }

    isTileClipped(): boolean {
        return true;
    }
}
