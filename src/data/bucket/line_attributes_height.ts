import {createLayout, type StructArrayLayout, type StructArrayMember} from '../../util/struct_array.ts';

export const lineLayoutAttributesHeight: StructArrayLayout = createLayout([
    {name: 'a_height', components: 1, type: 'Float32'}
]);

export const members: StructArrayMember[] = lineLayoutAttributesHeight.members;
export const size: number = lineLayoutAttributesHeight.size;
export const alignment: number = lineLayoutAttributesHeight.alignment;
