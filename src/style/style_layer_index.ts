import {createWorkerStyleLayer} from './create_worker_style_layer.ts';
import {featureFilter, groupByLayout} from '@maplibre/maplibre-gl-style-spec';
import {GEOJSON_TILE_LAYER_NAME} from '../data/feature_index.ts';

import type {StyleLayer} from './style_layer.ts';
import type {FillLayerSpecification, LayerSpecification} from '@maplibre/maplibre-gl-style-spec';

export type LayerConfigs = {[_: string]: LayerSpecification};

export class StyleLayerIndex {
    /**
     * The layer families each source layer of each source draws, keyed by source id and source layer id. Both levels
     * are null-prototype objects, since the ids come from the style and a `__proto__` id would otherwise resolve to
     * `Object.prototype` and have the families written onto it.
     */
    familiesBySource: Record<string, Record<string, StyleLayer[][]>>;
    keyCache: {[source: string]: string};

    _layerConfigs: LayerConfigs;
    _layers: {[_: string]: StyleLayer};

    constructor(layerConfigs?: LayerSpecification[] | null, globalState?: Record<string, any>) {
        this.keyCache = {};
        if (layerConfigs) {
            this.replace(layerConfigs, globalState);
        }
    }

    replace(layerConfigs: LayerSpecification[], globalState?: Record<string, any>): void {
        this._layerConfigs = {};
        this._layers = {};
        this.update(layerConfigs, [], globalState);
    }

    update(layerConfigs: LayerSpecification[], removedIds: string[], globalState?: Record<string, any>): void {
        for (const layerConfig of layerConfigs) {
            const layer = createWorkerStyleLayer(layerConfig, globalState);
            if (!layer) {
                this._remove(layerConfig.id);
                continue;
            }

            this._layerConfigs[layerConfig.id] = layerConfig;
            this._layers[layerConfig.id] = layer;
            layer._featureFilter = featureFilter(layer.filter, `layers[${layerConfig.id}].filter`, globalState);
            if (this.keyCache[layerConfig.id])
                delete this.keyCache[layerConfig.id];
        }
        for (const id of removedIds) {
            this._remove(id);
        }

        this.familiesBySource = Object.create(null);

        const groups = groupByLayout(Object.values(this._layerConfigs), this.keyCache).flatMap(splitByRoundedCornerDistance);

        for (const layerConfigs of groups) {
            const layers = layerConfigs.map((layerConfig) => this._layers[layerConfig.id]);

            const layer = layers[0];
            if (layer.isHidden()) {
                continue;
            }

            const sourceId = layer.source || '';
            let sourceGroup = this.familiesBySource[sourceId];
            sourceGroup ||= this.familiesBySource[sourceId] = Object.create(null);

            const sourceLayerId = layer.sourceLayer || GEOJSON_TILE_LAYER_NAME;
            let sourceLayerFamilies = sourceGroup[sourceLayerId];
            sourceLayerFamilies ||= sourceGroup[sourceLayerId] = [];

            sourceLayerFamilies.push(layers);
        }
    }

    _remove(id: string): void {
        delete this.keyCache[id];
        delete this._layerConfigs[id];
        delete this._layers[id];
    }
}

/**
 * Splits a group of layers that would share a bucket wherever their `fill-rounded-corner-distance` differs.
 * A fill bucket rounds its geometry by that distance, so layers that ask for different ones cannot share it,
 * although `groupByLayout` only compares layout-affecting properties.
 * @param group - Layers that `groupByLayout` put in one group
 */
function splitByRoundedCornerDistance(group: LayerSpecification[]): LayerSpecification[][] {
    if (group[0].type !== 'fill') return [group];
    const byDistance = new Map<string, LayerSpecification[]>();
    for (const layer of group) {
        const key = JSON.stringify((layer as FillLayerSpecification).paint?.['fill-rounded-corner-distance'] ?? null);
        const layers = byDistance.get(key);
        if (layers) layers.push(layer);
        else byDistance.set(key, [layer]);
    }
    return [...byDistance.values()];
}
