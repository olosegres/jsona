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
It possible to provide your own [IDeserializeCache](src/JsonaTypes.ts) manager:
```javascript
import Jsona from 'jsona';
import {MyOwnDeserializeCache} from './index';

export const dataFormatter = new Jsona({
    DeserializeCache: MyOwnDeserializeCache
});
```

### Releases (maintainers)
Releases are automated by GitHub Actions ([publish.yml](.github/workflows/publish.yml)), from `master` only; every push to `master` and every pull request runs the [tests](.github/workflows/test.yml). The rules live in [scripts/release-plan.mjs](scripts/release-plan.mjs).
- **Daily** (09:37 Asia/Tbilisi) the release workflow compares what ships (`src/`, `package.json`, `rollup.config.js`, `tsconfig.json`) with the last release's tag: no difference → no release. Otherwise the commits that touched those files pick the version: a `feat` → minor, anything else → patch.
- **A breaking change** (`feat!:`, `fix!:`, `perf-fix!:` … or a `BREAKING CHANGE:` footer) is never released automatically, not even as a patch or a minor asked for by hand: run the workflow with `bump=major`.
- **By hand**: Actions → *Release to npm* → *Run workflow* (`bump`, `force`, `dryRun`). To pick the version yourself, set it in `package.json` on `master` (`npm version <version> --no-git-tag-version`, commit, push) and run the workflow with `bump=auto`: it releases that version as is when it is at least what the commits need. Pushing a `v*` tag releases nothing.
- Each release runs the tests, publishes to npm with provenance (trusted publishing, no npm token), then commits the version to `master`, tags `vX.Y.Z` and creates a GitHub Release.

**When a release did not finish** — npm's `latest` has no `vX.Y.Z` tag on `master`, so every later run stops with an error:
1. Re-run the failed jobs of that release run (Actions → the run → *Re-run failed jobs*; the run is linked from the version's provenance on npmjs.com). This works for 7 days, while the run's artifacts are kept.
2. Otherwise finish by hand. Find the commit the run released (its `Commit` on the run page; npm's provenance names it too). If the run bumped the version (`chore(release): X.Y.Z` is not on `master`): `git checkout <that commit>`, `npm version X.Y.Z --no-git-tag-version`, commit `chore(release): X.Y.Z`, `git tag -a vX.Y.Z -m X.Y.Z`, then merge that commit into `master` and `git push origin master vX.Y.Z` (keep any newer version on `master` when the merge conflicts). If `package.json` already carried X.Y.Z: `git tag -a vX.Y.Z <that commit> -m X.Y.Z && git push origin vX.Y.Z`. Then create the GitHub Release for the tag.
3. A `vX.Y.Z` tag that points at the wrong commit also stops the run: delete it on GitHub (`git push origin :refs/tags/vX.Y.Z`) and go on with step 2.

### License
Jsona, examples provided in this repository and in the documentation are [MIT licensed](./LICENSE).
