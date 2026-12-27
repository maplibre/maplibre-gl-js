import {createLayout, type StructArrayLayout} from '../../util/struct_array.ts';

/** `width` is the length of the dash pattern in line widths, so it can be fractional. */
export const dashAttributes: StructArrayLayout = createLayout([
    // [0, y, height, width]
    {name: 'a_dasharray_from', components: 4, type: 'Float32'},
    {name: 'a_dasharray_to', components: 4, type: 'Float32'},
]);
