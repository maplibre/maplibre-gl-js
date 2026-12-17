import {polygonIntersectsMultiPolygon} from '../../util/intersection_tests.ts';
import {type LayerQuery, translateDistance, translate} from '../query_utils.ts';

import type {FillStyleLayer} from './fill_style_layer.ts';
import type {QueryIntersectsFeatureParams} from '../style_layer.ts';

export const fillQuery: LayerQuery<FillStyleLayer> = {
    queryRadius(): number {
        return translateDistance(this.paint.get('fill-translate'));
    },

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
};
