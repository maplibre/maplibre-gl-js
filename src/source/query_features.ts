import {getCameraMath} from '../camera/camera_math_factory.ts';
import {Bounds} from '../geo/bounds.ts';
import {MercatorCoordinate} from '../geo/mercator_coordinate.ts';
import {getCoveringTilesDetailsProvider} from '../geo/projection/covering_tiles_details_provider_factory.ts';

import type Point from '@mapbox/point-geometry';
import type {TileManager} from '../tile/tile_manager.ts';
import type {StyleLayer} from '../style/style_layer.ts';
import type {CollisionIndex} from '../symbol/collision_index.ts';
import type {RetainedQueryData} from '../symbol/placement.ts';
import type {FilterSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {GeoJSONFeature, MapGeoJSONFeature} from '../util/vectortile_to_geojson.ts';
import type {QueryResults, QueryResultsItem} from '../data/feature_index.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';
import type {CameraTerrain} from '../camera/camera_terrain_utils.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

/**
 * Half the width of the world in mercator coordinates, which span from 0 to 1.
 */
const HALF_WORLD = 0.5;

/**
 * @internal
 * Where the points of a query on the screen meet the ground.
 */
export type GroundQueryGeometry = {
    queryGeometry: MercatorCoordinate[];
    /** The query geometry extended towards the camera where a 3D layer is queried, see {@link CameraMath.getCameraQueryGeometry}. */
    cameraQueryGeometry: MercatorCoordinate[];
};

type RenderedFeatureLayer = {
    wrappedTileID: string;
    queryResults: QueryResults;
};

/**
 * Options to pass to query the map for the rendered features
 */
export type QueryRenderedFeaturesOptions = {
    /**
     * An array or set of [style layer IDs](https://maplibre.org/maplibre-style-spec/#layer-id) for the query to inspect.
     * Only features within these layers will be returned. If this parameter is undefined, all layers will be checked.
     */
    layers?: string[] | Set<string>;
    /**
     * A [filter](https://maplibre.org/maplibre-style-spec/layers/#filter) to limit query results.
     */
    filter?: FilterSpecification;
    /**
     * An array of string representing the available images
     */
    availableImages?: string[];
    /**
     * Whether to check if the `options.filter` conforms to the MapLibre Style Specification. Disabling validation is a performance optimization that should only be used if you have previously validated the values you will be passing to this function.
     */
    validate?: boolean;
};

/**
 * @internal
 * A version of QueryRenderedFeaturesOptions used internally
 */
export type QueryRenderedFeaturesOptionsStrict = Omit<QueryRenderedFeaturesOptions, 'layers'> & {
    layers: Set<string> | null;
    globalState?: Record<string, any>;
};

/**
 * The options object related to the {@link Map.querySourceFeatures} method
 */
export type QuerySourceFeatureOptions = {
    /**
     * The name of the source layer to query. *For vector tile sources, this parameter is required.* For GeoJSON sources, it is ignored.
     */
    sourceLayer?: string;
    /**
     * A [filter](https://maplibre.org/maplibre-style-spec/layers/#filter)
     * to limit query results.
     */
    filter?: FilterSpecification;
    /**
     * Whether to check if the `parameters.filter` conforms to the MapLibre Style Specification. Disabling validation is a performance optimization that should only be used if you have previously validated the values you will be passing to this function.
     * @defaultValue true
     */
    validate?: boolean;
};

/**
 * @internal
 * A version of QuerySourceFeatureOptions used internally
 */
export type QuerySourceFeatureOptionsStrict = QuerySourceFeatureOptions & {
    globalState?: Record<string, any>;
    /**
     * The map projection's world-to-lng/lat mapping for the returned geometry.
     */
    worldCoordinateHelper: WorldCoordinateHelper;
};

export type QueryRenderedFeaturesResults = {
    [key: string]: QueryRenderedFeaturesResultsItem[];
};

export type QueryRenderedFeaturesResultsItem = QueryResultsItem & { feature: MapGeoJSONFeature };

function queryIncludes3DLayer(layers: Set<string> | undefined, styleLayers: {[_: string]: StyleLayer}, sourceID: string) {
    if (layers) {
        for (const layerID of layers) {
            const layer = styleLayers[layerID];
            if (layer?.source === sourceID && layer.type === 'fill-extrusion') {
                return true;
            }
        }
    } else {
        for (const key in styleLayers) {
            const layer = styleLayers[key];
            if (layer.source === sourceID && layer.type === 'fill-extrusion') {
                return true;
            }
        }
    }
    return false;
}

/**
 * Projects a screen geometry to mercator coordinates.
 *
 * A geometry that the projection wrapped around the antimeridian always spans more than half the world, which tells
 * it apart from one that only fails the cover check by a rounding error, such as a query line near the prime meridian.
 * @param geom - The geometry in screen pixels.
 * @param project - Projects a screen point to mercator coordinates.
 * @param checkWrap - Whether to move a geometry that the projection wrapped around the antimeridian back next to the
 * rest of it, for projections that do not render world copies.
 */
function transformBbox(geom: Point[], project: (point: Point) => MercatorCoordinate, checkWrap: boolean): MercatorCoordinate[] {
    let transformed = geom.map(project);
    if (checkWrap) {
        // If the projection does not allow world copies, then a bounding box may span the antimeridian and
        // instead of a bounding box going from 179°E to 179°W, it goes from 179°W to 179°E and covers the entire
        // planet except for what should be inside it.
        const bounds = Bounds.fromPoints(geom);
        bounds.shrinkBy(Math.min(bounds.width(), bounds.height()) * 0.001);
        const projected = bounds.map(project);

        const newBounds = Bounds.fromPoints(transformed);

        if (newBounds.width() > HALF_WORLD && !newBounds.covers(projected)) {
            transformed = transformed.map((coord) => coord.x > HALF_WORLD ?
                new MercatorCoordinate(coord.x - 1, coord.y, coord.z) :
                coord
            );
        }
    }
    return transformed;
}

/** Finds where the points of a query on the screen meet the ground, which is the terrain where there is one. */
export function getGroundQueryGeometry(points: Point[], has3DLayer: boolean, projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain?: CameraTerrain): GroundQueryGeometry {
    const cameraMath = getCameraMath(projectedCamera);
    const checkWrap = !getCoveringTilesDetailsProvider(projectedCamera).allowWorldCopies();
    const cameraPoints = has3DLayer ? cameraMath.getCameraQueryGeometry(projectedCamera, points) : points;
    const project = (point: Point) => cameraMath.screenPointToMercatorCoordinate(projectedCamera, worldCoordinateHelper, point, terrain);

    return {
        queryGeometry: transformBbox(points, project, checkWrap),
        cameraQueryGeometry: transformBbox(cameraPoints, project, checkWrap)
    };
}

export function queryRenderedFeatures(
    tileManager: TileManager,
    styleLayers: {[_: string]: StyleLayer},
    serializedLayers: {[_: string]: any},
    queryGeometry: Point[],
    params: QueryRenderedFeaturesOptionsStrict | undefined,
    projectedCamera: ProjectedCamera,
    worldCoordinateHelper: WorldCoordinateHelper,
    getElevation: undefined | ((id: OverscaledTileID, x: number, y: number) => number),
    terrain?: CameraTerrain
): QueryRenderedFeaturesResults {

    const has3DLayer = queryIncludes3DLayer(params?.layers ?? null, styleLayers, tileManager.id);
    const maxPitchScaleFactor = getCameraMath(projectedCamera).maxPitchScaleFactor(projectedCamera);
    const groundQueryGeometry = getGroundQueryGeometry(queryGeometry, has3DLayer, projectedCamera, worldCoordinateHelper, terrain);
    const tilesIn = tileManager.tilesIn(groundQueryGeometry, maxPitchScaleFactor, projectedCamera);

    tilesIn.sort(sortTilesIn);
    const renderedFeatureLayers: RenderedFeatureLayer[] = [];
    for (const tileIn of tilesIn) {
        renderedFeatureLayers.push({
            wrappedTileID: tileIn.tileID.wrapped().key,
            queryResults: tileIn.tile.queryRenderedFeatures(
                styleLayers,
                serializedLayers,
                tileManager.getState(),
                tileIn.queryGeometry,
                tileIn.cameraQueryGeometry,
                tileIn.scale,
                params,
                projectedCamera,
                worldCoordinateHelper,
                maxPitchScaleFactor,
                getElevation ? (x: number, y: number) => getElevation(tileIn.tileID, x, y) : undefined,
            )
        });
    }

    const result = mergeRenderedFeatureLayers(renderedFeatureLayers);

    return convertFeaturesToMapFeatures(result, tileManager);
}

export function queryRenderedSymbols(styleLayers: {[_: string]: StyleLayer},
    serializedLayers: {[_: string]: StyleLayer},
    tileManagers: {[_: string]: TileManager},
    queryGeometry: Point[],
    params: QueryRenderedFeaturesOptionsStrict,
    collisionIndex: CollisionIndex,
    retainedQueryData: {
        [_: number]: RetainedQueryData;
    },
    worldCoordinateHelper: WorldCoordinateHelper): QueryRenderedFeaturesResults {
    const result: QueryResults = {};
    const renderedSymbols = collisionIndex.queryRenderedSymbols(queryGeometry);
    const bucketQueryData: RetainedQueryData[] = [];
    for (const bucketInstanceId of Object.keys(renderedSymbols).map(Number)) {
        bucketQueryData.push(retainedQueryData[bucketInstanceId]);
    }
    bucketQueryData.sort(sortTilesIn);

    for (const queryData of bucketQueryData) {
        const bucketSymbols = queryData.featureIndex.lookupSymbolFeatures(
            renderedSymbols[queryData.bucketInstanceId],
            serializedLayers,
            queryData.bucketIndex,
            queryData.sourceLayerIndex,
            {
                filterSpec: params.filter,
                globalState: params.globalState,
                worldCoordinateHelper
            },
            params.layers,
            params.availableImages,
            styleLayers);

        for (const layerID in bucketSymbols) {
            result[layerID] ||= [];
            const layerSymbols = bucketSymbols[layerID];
            layerSymbols.sort((a, b) => {
                // Match topDownFeatureComparator from FeatureIndex, but using
                // most recent sorting of features from bucket.sortFeatures
                const featureSortOrder = queryData.featureSortOrder;
                if (featureSortOrder) {
                    // queryRenderedSymbols documentation says we'll return features in
                    // "top-to-bottom" rendering order (aka last-to-first).
                    // Actually, there can be multiple symbol instances per feature, so
                    // we sort each feature based on the first matching symbol instance.
                    const sortedA = featureSortOrder.indexOf(a.featureIndex);
                    const sortedB = featureSortOrder.indexOf(b.featureIndex);
                    return sortedB - sortedA;
                } else {
                    // Bucket hasn't been re-sorted based on angle, so use the
                    // reverse of the order the features appeared in the data.
                    return b.featureIndex - a.featureIndex;
                }
            });
            for (const symbolFeature of layerSymbols) {
                result[layerID].push(symbolFeature);
            }
        }
    }

    return convertFeaturesToMapFeaturesMultiple(result, styleLayers, tileManagers);
}

export function querySourceFeatures(tileManager: TileManager, params: QuerySourceFeatureOptionsStrict): GeoJSONFeature[] {
    const tiles = tileManager.getRenderableIds().map((id) => {
        return tileManager.getTileByID(id);
    });

    const result: GeoJSONFeature[] = [];

    const dataTiles = {};
    for (const tile of tiles) {
        const dataID = tile.tileID.canonical.key;
        if (!dataTiles[dataID]) {
            dataTiles[dataID] = true;
            tile.querySourceFeatures(result, params);
        }
    }

    return result;
}

function sortTilesIn(a: {tileID: OverscaledTileID}, b: {tileID: OverscaledTileID}) {
    const idA = a.tileID;
    const idB = b.tileID;
    return (idA.overscaledZ - idB.overscaledZ) || (idA.canonical.y - idB.canonical.y) || (idA.wrap - idB.wrap) || (idA.canonical.x - idB.canonical.x);
}

function mergeRenderedFeatureLayers(tiles: RenderedFeatureLayer[]): QueryResults {
    // Merge results from all tiles, but if two tiles share the same
    // wrapped ID, don't duplicate features between the two tiles
    const result: QueryResults = {};
    const wrappedIDLayerMap = {};
    for (const {queryResults, wrappedTileID} of tiles) {
        wrappedIDLayerMap[wrappedTileID] ||= {};
        const wrappedIDLayers = wrappedIDLayerMap[wrappedTileID];
        for (const layerID in queryResults) {
            const tileFeatures = queryResults[layerID];
            wrappedIDLayers[layerID] ||= {};
            const wrappedIDFeatures = wrappedIDLayers[layerID];
            result[layerID] ||= [];
            for (const tileFeature of tileFeatures) {
                if (!wrappedIDFeatures[tileFeature.featureIndex]) {
                    wrappedIDFeatures[tileFeature.featureIndex] = true;
                    result[layerID].push(tileFeature);
                }
            }
        }
    }
    return result;
}

function convertFeaturesToMapFeatures(result: QueryResults, tileManager: TileManager): QueryRenderedFeaturesResults {
    // Merge state from TileManager into the results
    for (const layerID in result) {
        for (const featureWrapper of result[layerID]) {
            convertFeatureToMapFeature(featureWrapper, tileManager);
        }
    }
    return result as QueryRenderedFeaturesResults;
}

function convertFeaturesToMapFeaturesMultiple(result: QueryResults, styleLayers: {[_: string]: StyleLayer}, tileManagers: {[_: string]: TileManager}): QueryRenderedFeaturesResults {
    // Merge state from TileManager into the results
    for (const layerName in result) {
        for (const featureWrapper of result[layerName]) {
            const layer = styleLayers[layerName];
            const tileManager = tileManagers[layer.source];
            convertFeatureToMapFeature(featureWrapper, tileManager);
        };
    }
    return result as QueryRenderedFeaturesResults;
}

function convertFeatureToMapFeature(featureWrapper: QueryResultsItem, tileManager: TileManager) {
    const feature = featureWrapper.feature as MapGeoJSONFeature;
    const state = tileManager.getFeatureState(feature.layer['source-layer'], feature.id);
    feature.source = feature.layer.source;
    if (feature.layer['source-layer']) {
        feature.sourceLayer = feature.layer['source-layer'];
    }
    feature.state = state;
}
