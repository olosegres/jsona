# Jsona
JSON API [v1.0 specification](http://jsonapi.org/format/1.0/) serializer and deserializer for use on the server and in the browser.
* From JSON to simplified objects
* Back from simplified objects to JSON (in according with [json:api specification](http://jsonapi.org/format/1.0/))
* Also from "reduxObject" to simplified objects (`reduxObject` is a result object of [json-api-normalizer](https://github.com/yury-dymov/json-api-normalizer))

[![NPM](https://img.shields.io/npm/v/jsona.svg)](https://www.npmjs.com/package/jsona/)
[![dependencies](https://img.shields.io/static/v1?label=dependencies&message=none&color=success)](https://www.npmjs.com/package/jsona/)
[![downloads](https://img.shields.io/npm/dm/jsona.svg)](https://www.npmjs.com/package/jsona/)

#### What problem does it solve?
When you work with API standardized to [json:api specification](http://jsonapi.org/format/1.0/), you're dealing with a special and optimized JSON data format in the request and response body.
You can get data of several entities that are related to each other, but you'll receive it in array (included).
You may need to send modified back to server (or new data) in accordance with specification.

This may puzzle you with the following questions:

* How to get necessary entity from `included` array many times more inconvenient and optimal?
* How to describe data from server, working with typings (TypeScript, Flow)?
* How to send JSON to the server without manually assembling JSON in accordance with specification?

### Installation

```
npm i jsona --save
```
or

```
yarn add jsona
```


### How to use

You need to instantiate Jsona once, then use its public methods to convert data.
```javascript
import Jsona from 'jsona';
const dataFormatter = new Jsona();
```

#### deserialize - creates simplified object(s) from json
```javascript
const json = {
    data: {
          type: 'town',
          id: '123',
          attributes: {
              name: 'Barcelona'
          },
          relationships: {
              country: {
                  data: {
                      type: 'country',
                      id: '32'
                  }
              }
          }
    },
    included: [{
        type: 'country',
        id: '32',
        attributes: {
            name: 'Spain'
        }
    }]
};

const town = dataFormatter.deserialize(json);
console.log(town); // will output:
/* {
    type: 'town',
    id: '123',
    name: 'Barcelona',
    country: {
        type: 'country',
        id: '32',
        name: 'Spain'
    },
    relationshipNames: ['country']
} */
```

`deserialize` checks resource identifiers and limits repeated model construction. It is not a full JSON:API validator. The following errors start with `Jsona can not deserialize` and omit the offending values:
- the body is a string that is not valid JSON, or the body is not a JSON object (`null`, a number, an array). A document with `"data": null` or without `data` still returns `undefined`;
- a resource or linkage has a non-object value, a missing or empty `type`, a non-string `type`, or an `id` other than a string or number (absent and `null` ids are accepted). Null entries in resource and linkage arrays are skipped for compatibility;
- `included` is present and non-null but not an array, or a resource's `attributes`, `relationships` or `meta` is present but not an object. Metadata that fails serialization for a cache key also raises an error;
- repeated models exceed the work budget. This includes copying relationships, converting nested attributes and, with `camelizeMeta`, converting resource metadata even on otherwise empty resources. The budget reads the mapper's `camelizeAttributes`, `camelizeRelationships` and `camelizeMeta` fields rather than its class, so it also counts a `SwitchCaseJsonMapper` from the other build (ESM or CommonJS) than `Jsona`, and charges a custom mapper with such a field as if it converted.

Both built-in mappers drop an attribute or relationship named `relationshipNames`: JSON:API allows that name, but Jsona uses it to list relationships. With case conversion enabled, `SwitchCaseJsonMapper` drops an attribute such as `relationship-names` that converts to `relationshipNames`, but keeps a relationship named `relationship-names` under its original name.

##### Attributes and relationships named `type` or `id`

JSON:API reserves these two names, but some APIs send them. Such a field replaces the `type` or `id` of the model (a relationship wins over an attribute):

```javascript
dataFormatter.deserialize({data: {type: 'box', id: '1', attributes: {type: 'line'}}}); // {type: 'line', id: '1'}
```

- Version 1.14.4 dropped these fields by mistake; 1.14.5 restores them.
- Jsona itself finds related, included and cached resources by the `type` and `id` that the resource declares, never by such a field. The same goes for `denormalizeReduxObject`.
- The first replacement prints one `console.warn` per process. In 2.0 the model will keep its own `type` and `id`, and the properties mapper will get the clashing value instead.
- **On a server, do not trust `model.id` and `model.type` of a body sent by a client.** A client can send `{"type": "comment", "id": "5", "attributes": {"id": "999"}}`: a check of the id in the raw body sees 5, the model says 999. An id from `attributes` is not validated either and may be an object. Take both from the raw body after checking them, or reject bodies with these fields.

To keep both values now, move the field in your own mapper:

```typescript
import { Jsona, JsonPropertiesMapper } from 'jsona';
import type { TAnyKeyValueObject, TJsonaModel } from 'jsona';

class BoxMapper extends JsonPropertiesMapper {
    setAttributes(model: TJsonaModel, { type, ...attributes }: TAnyKeyValueObject) {
        super.setAttributes(model, type === undefined ? attributes : { ...attributes, attributeType: type });
    }
}

const dataFormatter = new Jsona({ jsonPropertiesMapper: new BoxMapper() });
```

##### Limits

Limit input size and nesting separately. Deep acyclic graphs and deeply nested case conversions can exhaust the call stack. Custom mappers and caches can do additional work. Built-in diagnostics omit whole models and JSON parser excerpts, but may include relationship names or a resource's `type` and `id`.

#### serialize - creates json from simplified object(s)
```javascript
const user = {
    type: 'user',
    id: 1,
    categories: [{ type: 'category', id: '1', name: 'First category' }],
    town: {
        type: 'town',
        id: '123',
        name: 'Barcelona',
        country: {
            type: 'country',
            id: '32',
            name: 'Spain'
        },
        relationshipNames: ['country']
    },
    relationshipNames: ['categories', 'town']
};

const newJson = dataFormatter.serialize({
    stuff: user, // can handle array
    includeNames: ['categories', 'town.country'] // can include deep relations via dot
});

console.log(newJson); // will output:
/* {
    data: {
        type: 'user',
        id: 1,
        relationships: {
            categories: {
                data: [{ type: 'category', id: '1' }]
            },
            town: {
                data: { type: 'town', id: '123' }
            }
        }
    },
    included: [{
        type: 'category',
        id: '1',
        attributes: {
            name: 'First category',
        }
    }, {
        type: 'town',
        id: '123',
        attributes: {
             name: 'Barcelona',
        },
        relationships: {
             country: {
                 data: {
                     type: 'country',
                     id: '32',
                 }
             }
        }
    }, {
        type: 'country',
        id: '32',
        attributes: {
            name: 'Spain',
        }
    }]
}*/
```

Include paths and relationship names are read as the model's own fields or getters its class defines: a relationship named `constructor` or `prototype` works like any other, a name the model does not have (`toString`, say) is ignored, and an `includeNames` path with a `__proto__` step is ignored. Wherever Jsona itself copies keys from input onto an object (model attributes and relationships, the case-switching mappers' conversion, the serializer's attributes and relationships), a `__proto__` key (never a valid JSON:API member name) is dropped. Values Jsona hands over as they are (for example nested attribute objects, `meta` and `links` with the default mapper) are not sanitized. Earlier versions (1.0.0–1.14.1) let `includeNames` paths pollute `Object.prototype` (issue #72).

#### denormalizeReduxObject - creates simplified object(s) from reduxObject
"reduxObject" - result object of [json-api-normalizer](https://github.com/yury-dymov/json-api-normalizer)

```javascript
const reduxObject = reduxStore.entities; // depends on where you store it
const town = dataFormatter.denormalizeReduxObject({reduxObject, entityType: 'town', entityIds: '123'});
console.log(town); // if there is such town and country in reduxObject, it will output:
/* {
    type: 'town',
    id: '123',
    name: 'Barcelona',
    country: {
        type: 'country',
        id: '34',
        name: 'Spain'
    },
    relationshipNames: ['country']
} */
```

### Customize

#### Build process and property names
You can control process of building simplified objects, just use your own [propertyMappers](src/simplePropertyMappers.ts) when Jsona instantiates.

With [IJsonPropertiesMapper](src/JsonaTypes.ts) you can implement your way of creation simplified objects (data models) from JSON, with [IModelPropertiesMapper](src/JsonaTypes.ts) implement how to give back values from data model to JSON.

The types, the built-in mappers and the helpers for lazy relationships are exported from the package root:
```typescript
import { JsonPropertiesMapper, defineRelationGetter, RELATIONSHIP_NAMES_PROP } from 'jsona';
import type { IJsonPropertiesMapper, IModelPropertiesMapper, IDeserializeCache, TJsonApiBody, TJsonaModel } from 'jsona';
```
Deep imports such as `jsona/lib/JsonaTypes` and `jsona/lib/simplePropertyMappers` (no file extension) work too.

It gives unlimited possibilities to integrate Jsona with react, redux, angular2

Example of passing your own [propertyMappers](src/simplePropertyMappers.ts) to Jsona:
```javascript
import Jsona from 'jsona';
import {MyModelPropertiesMapper, MyJsonPropertiesMapper} from 'myPropertyMappers';

export const dataFormatter = new Jsona({
    modelPropertiesMapper: MyModelPropertiesMapper,
    jsonPropertiesMapper: MyJsonPropertiesMapper
});
```
Also, there is built-in [switchCasePropertyMappers](src/switchCasePropertyMappers.ts), that you can use if need to automatically transform property names from kebab, snake, camel case and back. 

#### Cache
For faster creation of simplified objects from json, it uses a cache for already processed json-entity, see [DeserializeCache](src/cache.ts) that uses by default.
For a resource object with `attributes` or `relationships`, the deserializer memoizes related models by linkage `meta` before following links, even on cache misses. With the default cache and a truthy `id`, the primary model is separate from the related model. For absent, null, zero or empty-string ids, a link without metadata can reuse the primary model itself. Resources with neither `attributes` nor `relationships` get fresh models per linkage by default.
It possible to provide your own [IDeserializeCache](src/JsonaTypes.ts) manager:
```javascript
import Jsona from 'jsona';
import {MyOwnDeserializeCache} from './index';

export const dataFormatter = new Jsona({
    DeserializeCache: MyOwnDeserializeCache
});
```

### License
Jsona, examples provided in this repository and in the documentation are [MIT licensed](./LICENSE).
