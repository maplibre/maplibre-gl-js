import {Evented} from '../util/evented.ts';
import {validateStyle, validateAndEmit, type Validator} from './validate_style.ts';
import {getProperties, type LightProps, type LightPropsPossiblyEvaluated} from './light_properties.g.ts';
import {Transitionable, type Transitioning, type PossiblyEvaluated} from './properties.ts';
import {EvaluationParameters} from './evaluation_parameters.ts';

import type {LightSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {StyleSetterOptions} from '../style/style.ts';
import type {TransitionParameters} from './properties.ts';

export type EvaluatedLight = LightPropsPossiblyEvaluated & {
    /** Whether either `ambient-color` or `ambient-intensity` is explicitly set. */
    readonly hasExplicitAmbient: boolean;
};

/*
 * Represents the light used to light extruded features.
 */
export class Light extends Evented {
    _transitionable: Transitionable<LightProps>;
    _transitioning: Transitioning<LightProps>;
    properties: PossiblyEvaluated<LightProps, LightPropsPossiblyEvaluated>;

    constructor(lightOptions: LightSpecification, globalState: Record<string, any>) {
        super();
        this._transitionable = new Transitionable(getProperties(), 'light', globalState);
        this.setLight(lightOptions);
        this._transitioning = this._transitionable.untransitioned();
        this.recalculate(new EvaluationParameters(0));
    }

    getLight(): LightSpecification {
        return this._transitionable.serialize();
    }

    /** The light's values for drawing; unset `ambient-color` and `ambient-intensity` fall back to `color` and `1 - intensity`. */
    getEvaluated(): EvaluatedLight {
        const color = this.properties.get('color');
        const intensity = this.properties.get('intensity');
        const ambientColor = this.properties.get('ambient-color');
        const ambientIntensity = this.properties.get('ambient-intensity');
        const hasAmbientIntensity = Number.isFinite(ambientIntensity);
        return {
            anchor: this.properties.get('anchor'),
            position: this.properties.get('position'),
            color,
            intensity,
            'ambient-color': ambientColor ?? color,
            'ambient-intensity': hasAmbientIntensity ? ambientIntensity : 1 - intensity,
            'shadow-intensity': this.properties.get('shadow-intensity'),
            hasExplicitAmbient: ambientColor !== undefined || hasAmbientIntensity
        };
    }

    /**
     * Validates and applies the light. Returns false, after firing `error`, when
     * the value was rejected and nothing changed.
     */
    setLight(light: LightSpecification, options: StyleSetterOptions = {}): boolean {
        if (this._validate(validateStyle.light, light, options)) {
            return false;
        }

        this._transitionable.setValues(light);
        return true;
    }

    updateTransitions(parameters: TransitionParameters): void {
        this._transitioning = this._transitionable.transitioned(parameters, this._transitioning);
    }

    hasTransition(): boolean {
        return this._transitioning.hasTransition();
    }

    applyGlobalStateChange(refs: string[], priorGlobalState: Record<string, any>, parameters: TransitionParameters): void {
        this._transitioning = this._transitionable.applyGlobalStateChange(refs, priorGlobalState, this._transitioning, parameters);
    }

    recalculate(parameters: EvaluationParameters): void {
        this.properties = this._transitioning.possiblyEvaluate(parameters);
    }

    _validate(validate: Validator, value: unknown, options?: StyleSetterOptions): boolean {
        return validateAndEmit(this, validate, {value}, options);
    }
}
