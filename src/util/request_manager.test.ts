import {describe, test, expectTypeOf} from 'vitest';

import type {RequestTransformFunction, ResourceType} from './request_manager.ts';

describe('RequestTransformFunction', () => {
    test('takes the resource type as a required argument', () => {
        expectTypeOf<RequestTransformFunction>().parameters.toEqualTypeOf<[string, ResourceType]>();
    });
});
