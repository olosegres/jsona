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

`deserialize` is not a JSON:API validator: it reads loose bodies as far as it can. `null` or `[]` in place of `attributes`, `relationships`, `meta` or a single relationship, a missing or numeric `type`, and an `included` that is not an array cause no error. A string that is not valid JSON, or a body that is not an object, gives `undefined` and a `console.warn` that quotes nothing from the body.

Besides a missing body, it throws only in these cases (the message starts with `Jsona can not deserialize` and quotes nothing from the body):
- the `type` or `id` of a resource or a linkage is an object or an array, which could reach your database query as an operator (`{"$ne": null}`). An instance of a class with its own `toString`, such as an ObjectId, is accepted as an `id`;
- building the same resources again and again takes too much work. That happens when very many links, each with its own `meta`, lead to one resource that lists many others: for example one group that lists all its members, each linking the group with its own join date, or 800 users in 8 groups. Measured with Node 22 on a loaded server, such a group is read up to about 2100 members, where 1.14.0 read about 1800 and then overflowed the call stack; the stack depth depends on the environment. The limit grows with the size of the body, and the bodies of this kind that we built to block a server were refused within 0.6 to 1.5 seconds of CPU. For a trusted API raise it, for example `deserialize(body, {repeatedModelsWorkLimit: Infinity})`; for untrusted bodies you can lower it.

`denormalizeReduxObject` rejects an object or array as `type` or `id` in the same way.

##### Fields Jsona keeps aside

JSON:API reserves `type` and `id` for the resource itself, but some APIs send attributes or relationships with these names. The model's `type` and `id` are always the resource's own. The built-in mappers put every field that can not go onto the model under its own name into one of two containers, under its name exactly as in the body:

- `nonStandardAttributes`: attributes, their values as sent (no case conversion of names or nested keys);
- `nonStandardRelationships`: relationships, as related models (or `null` for `data: null`), built like any other relationship (lazy getters with `returnBuilderInRelations`).

A field goes aside when its model property name is:
- one Jsona writes itself: `type`, `id`, `relationshipNames`, `nonStandardAttributes`, `nonStandardRelationships`, `meta`, `links`, `resourceIdObjMeta`;
- the new name of a field in [`fieldsRemap`](#fieldsremap);
- already taken by another field of the resource: an attribute and a relationship of one name (the attribute stays on the model), or, with `SwitchCaseJsonMapper`, two names that convert to one (`foo-bar` and `fooBar`: the first one stays).

```javascript
dataFormatter.deserialize({
    data: {
        type: 'box', id: '1',
        attributes: {type: 'line', name: 'a', author: 'text'},
        relationships: {author: {data: {type: 'user', id: '2'}}},
    },
});
/* {
    type: 'box', id: '1', name: 'a', author: 'text',
    nonStandardAttributes: {type: 'line'},
    nonStandardRelationships: {author: {type: 'user', id: '2'}},
    relationshipNames: [],
} */
```

- A container is on the model only when it holds something. Its names are exported as `NON_STANDARD_ATTRIBUTES_PROP` and `NON_STANDARD_RELATIONSHIPS_PROP`.
- `serialize` sends both containers back under the names they hold, so a model from `deserialize` or `denormalizeReduxObject` round-trips (names that the switch-case mappers convert: see the next point). When a model has a field and a container entry of one name, the field wins. `includeNames` names such a relationship as in the JSON: `includeNames: ['author']`.
- With the switch-case mappers a name is converted back by rule, as the model does not keep the original: `foo-bar` comes back as sent, but `fooBar` as `foo-bar`, `line1` as `line-1` and `point-x-y` as `point-xY`. When the converted name belongs to a field kept aside or remapped, the field goes out under its model name instead. When two or more names convert to one, one of them can be lost (`3-d` and `3D`, for example).
- `serialize` writes only `type`, `id`, `attributes` and `relationships`: a resource's own `meta` and `links`, a linkage's `meta` and a relationship's `links` and `meta` never go out, and `model.meta`, `model.links` and `model.resourceIdObjMeta` are no attributes.
- The values in the containers are raw input: never validated (an `id` there may be an object).
- Jsona itself finds related, included and cached resources by the `type` and `id` that the resource declares, never by such a field. The same goes for `denormalizeReduxObject`.

##### fieldsRemap

To get such a field onto the model under a name of your choice, remap it. One section for attributes, one for relationships, so `attributes.type` and `relationships.type` can get different names:

```javascript
const dataFormatter = new Jsona({
    fieldsRemap: {attributes: {type: 'kind'}, relationships: {type: 'kindModel'}},
});
dataFormatter.deserialize({
    data: {type: 'box', id: '1', attributes: {type: 'line'}, relationships: {type: {data: {type: 'kind', id: '3'}}}},
});
// {type: 'box', id: '1', kind: 'line', kindModel: {type: 'kind', id: '3'}, relationshipNames: ['kindModel']}
```

- Keys are the field names as the API sends them, values the model property names. Both are used verbatim: `SwitchCaseJsonMapper` converts neither side, but it converts the nested keys of a remapped attribute's value, and `SwitchCaseModelMapper` converts them back.
- Any attribute or relationship may be remapped. A remapped field always goes onto the model, and takes its new name from a plain field that would have it: that one goes aside. `serialize` gives it back its own name.
- `includeNames` names a remapped relationship by its JSON name too: `includeNames: ['type']` in the example above, not `['kindModel']`.
- Tip: `fieldsRemap: {attributes: {meta: 'metaAttribute'}}` puts an attribute named `meta` on the model next to the resource's own `model.meta`.
- `new Jsona({fieldsRemap})` configures the built-in mappers that instance creates. With your own mappers, pass it to their constructors instead (`new JsonPropertiesMapper({fieldsRemap})`, `new ModelPropertiesMapper({fieldsRemap})`, and the options of both switch-case mappers): `fieldsRemap` together with a custom `jsonPropertiesMapper` or `modelPropertiesMapper` throws.
- An invalid `fieldsRemap` throws at construction: a new name that is not a non-empty string, `__proto__` on either side, one of the names Jsona writes itself (see above) as a new name, or two fields (of one section or of both) with one new name.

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

A related model without a `type` still goes out, as `{id}` alone, with a `console.error`: leaving it out of a list would tell the backend to remove that relation. When `includeNames` asks for such a model, `serialize` throws.

Include paths and relationship names are read as the model's own fields, or fields and getters it inherits, never as inherited functions: a relationship named `constructor` or `prototype` works like any other, a name the model does not have (`toString`, say) is ignored, and an `includeNames` path with a `__proto__` step is ignored. Wherever Jsona itself copies keys from input onto an object (model attributes and relationships, the case-switching mappers' conversion, the serializer's attributes and relationships), a `__proto__` key (never a valid JSON:API member name) is dropped. Values Jsona hands over as they are (for example nested attribute objects, `meta` and `links` with the default mapper) are not sanitized. Earlier versions (1.0.0–1.14.1) let `includeNames` paths pollute `Object.prototype` (issue #72).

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
import { JsonPropertiesMapper, defineRelationGetter, RELATIONSHIP_NAMES_PROP, NON_STANDARD_ATTRIBUTES_PROP, NON_STANDARD_RELATIONSHIPS_PROP } from 'jsona';
import type { IJsonPropertiesMapper, IModelPropertiesMapper, IDeserializeCache, TJsonApiBody, TJsonaModel, TJsonaFieldsRemap } from 'jsona';
```
Deep imports such as `jsona/lib/JsonaTypes` and `jsona/lib/simplePropertyMappers.js` (with or without `.js`) work too.

For mapper authors:
- The builders hand `setAttributes` and `setRelationships` the attributes and relationships as the body has them, `type` and `id` included. Where a field lands is the mapper's decision: a mapper that extends a built-in one gets the [rules above](#fields-jsona-keeps-aside) through `super`; one written from scratch decides itself. Jsona's own lookups, cache and `included` use the resource's declared `type` and `id`, whatever the mapper writes.
- `setRelationshipLinks` and `setRelationshipMeta` get the relationship's name as in the body, also for a remapped relationship or one in `nonStandardRelationships`.
- Extend a built-in mapper rather than wrap it (call one that your mapper holds): a wrapped one does not see what your methods write, so it takes every property already on a plain-object model for an attribute, and a relationship of that name goes to `nonStandardRelationships`. On a model that is an instance of a class it tells them apart.
- A built-in mapper's constructor takes `{fieldsRemap}` (see [fieldsRemap](#fieldsremap)); a subclass passes it on with `super(options)`.

The package ships ES2015 classes. A subclass of a mapper must be compiled for ES2015 or later (TypeScript `target`, Babel presets): compiled to ES5, it throws `Class constructor … cannot be invoked without 'new'`.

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
Also, there is built-in [switchCasePropertyMappers](src/switchCasePropertyMappers.ts), that you can use if need to automatically transform property names from kebab, snake, camel case and back. `SwitchCaseModelMapper` treats included models like the primary ones: their relationships go to `relationships`, and their names are converted once.

#### Cache
For faster creation of simplified objects from json, it uses a cache for already processed json-entity, see [DeserializeCache](src/cache.ts) that uses by default.
For a resource object with `attributes` or `relationships`, the deserializer memoizes related models by linkage `meta` before following links, even on cache misses. With the default cache and a truthy `id`, the primary model is separate from the related model. For absent, null, zero or empty-string ids, a link without metadata can reuse the primary model itself. So several links to one resource can give the same model object, even with a cache that returns nothing: changing it in one place changes it everywhere. Resources with neither `attributes` nor `relationships` get fresh models per linkage by default.
It possible to provide your own [IDeserializeCache](src/JsonaTypes.ts) manager:
```javascript
import Jsona from 'jsona';
import {MyOwnDeserializeCache} from './index';

export const dataFormatter = new Jsona({
    DeserializeCache: MyOwnDeserializeCache
});
```

### Upgrading from 1.x

2.0 changes what some bodies give, all around field names Jsona uses itself:

1. An attribute or relationship named `type` or `id` goes to `nonStandardAttributes` / `nonStandardRelationships`. 1.x replaced `model.type` / `model.id` with it (1.14.4 dropped it). To get it as a plain field, use [`fieldsRemap`](#fieldsremap).
2. An attribute and a relationship of one name: the attribute stays on the model, the relationship goes to `nonStandardRelationships`. 1.x replaced the attribute with the relationship. To keep the relationship on the model, remap it.
3. Attributes and relationships named `relationshipNames`, `nonStandardAttributes` or `nonStandardRelationships` go to `nonStandard*`. 1.14.4 and 1.14.5 dropped those named `relationshipNames`; the other two names were plain fields.
4. `SwitchCaseJsonMapper`: of two names that convert to one, the second goes to `nonStandard*` under its name in the body. 1.x kept the later one.
5. The one-time `console.warn` about a replaced `type` or `id` is gone. Custom mappers: the interfaces are unchanged; a mapper that extends a built-in one picks up the new rules.
6. Servers: with the built-in mappers, `model.id` and `model.type` are again the declared and validated ones. The containers hold raw input.
7. Attributes and relationships named `meta`, `links` or `resourceIdObjMeta` go to `nonStandard*`. In 1.x the resource's own member replaced such an attribute, and such a relationship replaced the resource's own member. `serialize` no longer sends `model.meta`, `model.links` and `model.resourceIdObjMeta` as attributes: to send an attribute with such a name, put it in `nonStandardAttributes` or [remap](#fieldsremap) it.
8. `SwitchCaseJsonMapper` converts the names and values of `attributes` that is an instance of a class, like those of a plain object. 1.x left them as they were. A parsed JSON body never has one.

### License
Jsona, examples provided in this repository and in the documentation are [MIT licensed](./LICENSE).
