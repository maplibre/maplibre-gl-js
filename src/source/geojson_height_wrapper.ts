import {GeoJSONWrapper} from '@maplibre/vt-pbf';

import type {BucketSourceFeature} from '../data/bucket.ts';

/**
 * Returns the third value of each position of a geojson-vt tile feature, ring by ring, or `undefined` when its
 * positions have only two. geojson-vt keeps the third value only when the index is built with `height: true`.
 */
function readHeights(feature: GeoJSONWrapper['features'][number]): number[][] | undefined {
    const rings = (feature.type === 1 ? [feature.geometry] : feature.geometry) as number[][][];
    if (rings[0]?.[0]?.length !== 3) return undefined;
    return rings.map(ring => ring.map(position => position[2]));
}

/**
 * A {@link GeoJSONWrapper} whose features also expose {@link BucketSourceFeature.loadHeights}, so that a
 * bucket can place each vertex at the height the GeoJSON gives it.
 */
export class GeoJSONHeightWrapper extends GeoJSONWrapper {
    feature(i: number): BucketSourceFeature {
        const feature: BucketSourceFeature = super.feature(i);
        const source = this.features[i];
        feature.loadHeights = () => readHeights(source);
        return feature;
    }
}
