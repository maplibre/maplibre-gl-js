# RequestTransformFunction

> **RequestTransformFunction** = (`url`: `string`, `resourceType`: [`ResourceType`](<https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/ResourceType/index.md>)) =\> [`RequestParameters`](<https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/RequestParameters/index.md>) | `Promise`\<[`RequestParameters`](<https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/RequestParameters/index.md>)\> | `undefined`

Defined in: [util/request\_manager.ts:21](<https://github.com/maplibre/maplibre-gl-js/blob/4598385389ccba024dff049ff39e7925ae555e29/src/util/request_manager.ts#L21>)

This function is used to transform a request. It is used just before executing the relevant request. MapLibre always passes the [ResourceType](<https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/ResourceType/index.md>) of the resource being requested.

## Parameters

| Parameter | Type |
| --- | --- |
| `url` | `string` |
| `resourceType` | [`ResourceType`](<https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/ResourceType/index.md>) |

## Returns

[`RequestParameters`](<https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/RequestParameters/index.md>) | `Promise`\<[`RequestParameters`](<https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/RequestParameters/index.md>)\> | `undefined`
