import {createLayout, type StructArrayLayout, type StructArrayMember} from '../../util/struct_array.ts';

/**
 * Per vertex, the height in meters the line is drawn at, measured from the ground or from sea level as the
 * source's `heightMode` says. Present only for lines whose source keeps heights.
 */
export const lineLayoutAttributesHeight: StructArrayLayout = createLayout([
    {name: 'a_height', components: 1, type: 'Float32'}
]);

export const members: StructArrayMember[] = lineLayoutAttributesHeight.members;
export const size: number = lineLayoutAttributesHeight.size;
export const alignment: number = lineLayoutAttributesHeight.alignment;
