import {sphericalToCartesian} from '../util/util.ts';

import type {LightPropsPossiblyEvaluated} from '../style/light_properties.g.ts';

/**
 * Returns the RGB factor that ground layers multiply their color by, `[1, 1, 1]` when ground lighting is off.
 */
export function groundLightFactor(light: Readonly<LightPropsPossiblyEvaluated> | undefined): [number, number, number] {
    const groundIntensity = light?.['ground-intensity'];
    if (!groundIntensity) return [1, 1, 1];

    const lightPos = sphericalToCartesian(light.position);
    const direct = light.intensity * Math.max(0, Math.min(1, lightPos[2]));
    const {color, 'ambient-color': ambientColor, 'ambient-intensity': ambientIntensity} = light;

    const litR = Math.min(1, ambientColor.r * ambientIntensity + color.r * direct);
    const litG = Math.min(1, ambientColor.g * ambientIntensity + color.g * direct);
    const litB = Math.min(1, ambientColor.b * ambientIntensity + color.b * direct);

    return [
        1 + (litR - 1) * groundIntensity,
        1 + (litG - 1) * groundIntensity,
        1 + (litB - 1) * groundIntensity,
    ];
}
