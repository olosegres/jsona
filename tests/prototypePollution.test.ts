/**
 * Prototype pollution and prototype poisoning through keys that come from input (GitHub issue #72 and the audit that followed it):
 * include paths, JSON:API member names, relationship names, `type` + `id` lookups, redux-object lookups.
 */
import { afterEach, describe, it } from 'node:test';
import { expect } from 'chai';
import Jsona from '../src';
import {
    JsonDeserializer,
    JsonPropertiesMapper,
    ModelPropertiesMapper,
    ModelsSerializer,
    SwitchCaseJsonMapper,
    SwitchCaseModelMapper,
} from '../src';
import { DeserializeCache } from '../src/cache';
import { createIncludeNamesTree } from '../src/utils';

const pollutedNames = ['pp', 'x', 'polluted', 'isAdmin'];
const originalToString = Object.prototype.toString;

const checkIsPrototypeClean = () => {
    for (const name of pollutedNames) {
        expect(Object.prototype.hasOwnProperty.call(Object.prototype, name), `Object.prototype.${name}`).to.equal(false);
    }
    expect(Object.prototype.toString).to.equal(originalToString);
    expect(String({})).to.equal('[object Object]');
};

const checkHasOwn = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

afterEach(() => {
    for (const name of pollutedNames) {
        delete (Object.prototype as Record<string, unknown>)[name];
    }
    Object.prototype.toString = originalToString;
});

const createArticle = () => ({
    type: 'article',
    id: '1',
    title: 'Hello',
    town: { type: 'town', id: '7', name: 'Springfield' },
    relationshipNames: ['town'],
});

describe('serialize: includeNames (issue #72)', () => {
    for (const path of ['__proto__.pp', '__proto__.toString', 'constructor.prototype.x', 'town.__proto__.pp', 'prototype.x']) {
        it(`does not touch Object.prototype through "${path}"`, () => {
            new Jsona().serialize({ stuff: createArticle(), includeNames: [path] });
            checkIsPrototypeClean();
        });
    }

    it('keeps the other include paths next to a __proto__ one', () => {
        const body = new Jsona().serialize({ stuff: createArticle(), includeNames: ['__proto__.pp', 'town'] });
        checkIsPrototypeClean();
        expect(body.included).to.deep.equal([{ type: 'town', id: '7', attributes: { name: 'Springfield' } }]);
    });

    it('builds the tree on own null-prototype nodes, skipping only paths with a __proto__ step', () => {
        const tree = Object.create(null);
        for (const chain of ['town.country', '__proto__.pp', 'town.__proto__', 'constructor.prototype.x', 'town.prototype']) {
            createIncludeNamesTree(chain, tree);
        }
        checkIsPrototypeClean();
        expect(Object.keys(tree)).to.deep.equal(['town', 'constructor']);
        expect(Object.keys(tree.town)).to.deep.equal(['country', 'prototype']);
        expect(Object.keys(tree.constructor)).to.deep.equal(['prototype']);
        expect(Object.keys(tree.constructor.prototype)).to.deep.equal(['x']);
        for (const node of [tree.town, tree.constructor, tree.constructor.prototype]) {
            expect(Object.getPrototypeOf(node)).to.equal(null);
        }
    });

    it('reads only own nodes of a caller-supplied plain tree', () => {
        const tree = {};
        createIncludeNamesTree('toString.x', tree);
        createIncludeNamesTree('hasOwnProperty.x', tree);
        createIncludeNamesTree('constructor.prototype.x', tree);
        checkIsPrototypeClean();
        expect(checkHasOwn(Object.prototype.toString, 'x')).to.equal(false);
        expect(checkHasOwn(Object.prototype.hasOwnProperty, 'x')).to.equal(false);
        expect(Object.keys(tree)).to.deep.equal(['toString', 'hasOwnProperty', 'constructor']);
    });

    it('never follows __proto__ in an include tree passed as an object', () => {
        const includeTree = JSON.parse('{"__proto__": {"pp": null}, "town": null}');
        const body = new Jsona().serialize({ stuff: createArticle(), includeNames: includeTree });
        checkIsPrototypeClean();
        expect(body.included).to.deep.equal([{ type: 'town', id: '7', attributes: { name: 'Springfield' } }]);
    });

    describe('relationships legitimately named constructor or prototype', () => {
        const createModel = () => ({
            type: 'class',
            id: '1',
            constructor: { type: 'function', id: 'f', name: 'Builder', prototype: { type: 'shape', id: 's', name: 'Proto' }, relationshipNames: ['prototype'] },
            prototype: { type: 'shape', id: 'p', name: 'Root' },
            sibling: { type: 'shape', id: 'q', name: 'Sibling' },
            relationshipNames: ['constructor', 'prototype', 'sibling'],
        });
        const expected = [
            { type: 'function', id: 'f', attributes: { name: 'Builder' }, relationships: { prototype: { data: { type: 'shape', id: 's' } } } },
            { type: 'shape', id: 's', attributes: { name: 'Proto' } },
            { type: 'shape', id: 'p', attributes: { name: 'Root' } },
            { type: 'shape', id: 'q', attributes: { name: 'Sibling' } },
        ];

        it('includes them, nested and with siblings, from an array of paths', () => {
            const body = new Jsona().serialize({ stuff: createModel(), includeNames: ['constructor.prototype', 'prototype', 'sibling'] });
            expect(body.included).to.deep.equal(expected);
        });

        it('includes them the same way from an include tree object', () => {
            const includeNames = { constructor: { prototype: null }, prototype: null, sibling: null } as Record<string, any>;
            const body = new Jsona().serialize({ stuff: createModel(), includeNames });
            expect(body.included).to.deep.equal(expected);
        });
    });
});

describe('serialize: SwitchCaseModelMapper keeps related models intact', () => {
    const createModel = () => ({
        type: 'article',
        id: '1',
        constructor: {
            type: 'person',
            id: '5',
            fullName: 'P',
            team: { type: 'team', id: '9', teamName: 'T' },
            relationshipNames: ['team'],
        },
        relationshipNames: ['constructor'],
    });
    const expectedIncluded = [
        { type: 'person', id: '5', attributes: { 'full-name': 'P' }, relationships: { team: { data: { type: 'team', id: '9' } } } },
        { type: 'team', id: '9', attributes: { 'team-name': 'T' } },
    ];

    for (const includeNames of [['constructor.team'], { constructor: { team: null } } as Record<string, any>]) {
        it(`links and includes constructor.team (${Array.isArray(includeNames) ? 'array' : 'tree'} form)`, () => {
            const body = new Jsona({ modelPropertiesMapper: new SwitchCaseModelMapper() }).serialize({ stuff: createModel(), includeNames });
            expect((body.data as { relationships: object }).relationships).to.deep.equal({ constructor: { data: { type: 'person', id: '5' } } });
            expect(body.included).to.deep.equal(expectedIncluded);
        });
    }

    it('converts only the keys of the relationship dictionary', () => {
        const model = { type: 'article', id: '1', mainAuthor: { type: 'person', id: '5', fullName: 'P', relationshipNames: [] as string[] }, relationshipNames: ['mainAuthor'] };
        const relationships = new SwitchCaseModelMapper().getRelationships(model);
        expect(Object.keys(relationships)).to.deep.equal(['main-author']);
        expect(relationships['main-author']).to.equal(model.mainAuthor);
    });
});

describe('serialize: relationship lookups', () => {
    it('ignores a requested include that the model does not have, even when Object.prototype has it', () => {
        const body = new Jsona().serialize({ stuff: createArticle(), includeNames: ['toString', 'hasOwnProperty.x', 'town'] });
        expect(body.included).to.deep.equal([{ type: 'town', id: '7', attributes: { name: 'Springfield' } }]);
    });

    it('reads declared relationships from the model, not from Object.prototype', () => {
        const model = { ...createArticle(), relationshipNames: ['toString', 'town', 'missing'] };
        const relationships = new ModelPropertiesMapper().getRelationships(model);
        expect(Object.keys(relationships)).to.deep.equal(['town']);
        const { relationships: serialized } = new Jsona().serialize({ stuff: model }).data as { relationships: Record<string, unknown> };
        expect(Object.keys(serialized)).to.deep.equal(['town']);
        expect(serialized.town).to.deep.equal({ data: { type: 'town', id: '7' } });
    });

    it('reads relationships of a custom mapper as own entries only, never following __proto__', () => {
        // A mapper returning an ordinary object: inherited members and an own "__proto__" key must not be followed.
        class PlainRelationshipsMapper extends ModelPropertiesMapper {
            getRelationships(model: { type: string }) {
                return model.type === 'article'
                    ? JSON.parse('{"__proto__": {"type": "secret", "id": "9"}, "town": {"type": "town", "id": "7"}}')
                    : undefined;
            }
        }
        const jsona = new Jsona({ modelPropertiesMapper: new PlainRelationshipsMapper() });
        const stuff = { type: 'article', id: '1' };
        const errors: unknown[] = [];
        const originalError = console.error;
        console.error = (...args: unknown[]) => errors.push(args);
        try {
            for (const includeNames of [['toString', 'town'], JSON.parse('{"__proto__": null, "toString": null, "town": null}')]) {
                const body = jsona.serialize({ stuff, includeNames });
                expect(body.included).to.deep.equal([{ type: 'town', id: '7', attributes: {} }]);
            }
        } finally {
            console.error = originalError;
        }
        // Nothing inherited was even attempted (an attempt would be skipped with an error).
        expect(errors).to.deep.equal([]);
    });

    it('keeps relationships that are own lazy getters, explicit nulls, and accessors of a model class', () => {
        class Article {
            type = 'article';
            id = '1';
            relationshipNames = ['author', 'editor', 'lazy'];
            editor = null;
            get author() {
                return { type: 'person', id: '5' };
            }
        }
        const model = new Article() as Article & Record<string, unknown>;
        Object.defineProperty(model, 'lazy', { enumerable: true, configurable: true, get: () => ({ type: 'tag', id: '3' }) });
        const relationships = new ModelPropertiesMapper().getRelationships(model);
        expect(relationships).to.deep.equal({ author: { type: 'person', id: '5' }, editor: null, lazy: { type: 'tag', id: '3' } });
    });

    it('ignores a declared but unset class relationship named constructor, next to a real one', () => {
        class Article {
            type = 'article';
            id = '1';
            relationshipNames = ['constructor', 'author', 'town'];
            town = { type: 'town', id: '7', name: 'Springfield' };
            get author() {
                return { type: 'person', id: '5', name: 'P' };
            }
        }
        const stuff = new Article();
        expect(Object.keys(new ModelPropertiesMapper().getRelationships(stuff))).to.deep.equal(['author', 'town']);
        const expectedIncluded = [
            { type: 'person', id: '5', attributes: { name: 'P' } },
            { type: 'town', id: '7', attributes: { name: 'Springfield' } },
        ];
        for (const includeNames of [['constructor', 'author', 'town'], { constructor: null, author: null, town: null } as Record<string, any>]) {
            const body = new Jsona().serialize({ stuff, includeNames });
            expect(Object.keys((body.data as { relationships: object }).relationships)).to.deep.equal(['author', 'town']);
            expect(body.included).to.deep.equal(expectedIncluded);
        }
        // Own constructor data on a class instance is still a relationship.
        const withOwn = Object.assign(new Article(), { constructor: { type: 'factory', id: '3' } });
        expect(Object.keys(new ModelPropertiesMapper().getRelationships(withOwn))).to.deep.equal(['constructor', 'author', 'town']);
    });

    it('throws on an included item whose type is not a non-empty string', () => {
        class TypelessMapper extends ModelPropertiesMapper {
            getRelationships(model: { type: string }) {
                return model.type === 'article' ? { bad: { id: '2' }, good: { type: 'tag', id: '3' } } : undefined;
            }
        }
        const originalError = console.error;
        console.error = () => undefined;
        try {
            expect(() => new Jsona({ modelPropertiesMapper: new TypelessMapper() }).serialize({
                stuff: { type: 'article', id: '1' },
                includeNames: ['bad', 'good'],
            })).to.throw(Error, /type of a related model is not set or incorrect$/);
        } finally {
            console.error = originalError;
        }
    });

    it('keeps relationship items whose type is not a non-empty string: a shorter list would remove relations', () => {
        const model = {
            type: 'article',
            id: '1',
            single: { id: '2' },
            many: [{ type: 'tag', id: '1' }, { id: '2' }, { type: 7, id: '3' }],
            relationshipNames: ['single', 'many'],
        };
        const originalError = console.error;
        let errorCount = 0;
        console.error = () => { errorCount += 1; };
        try {
            const relationships = new ModelsSerializer(new ModelPropertiesMapper()).buildRelationshipsByModel(model);
            expect(relationships).to.deep.equal({
                single: { data: { type: undefined, id: '2' } },
                many: { data: [{ type: 'tag', id: '1' }, { type: undefined, id: '2' }, { type: 7, id: '3' }] },
            });
            expect(errorCount).to.equal(3);
        } finally {
            console.error = originalError;
        }
    });
});

describe('serialize: models with prototype-related keys', () => {
    it('does not give the output attributes an attacker prototype (both model mappers)', () => {
        const model = JSON.parse('{"type": "user", "id": "1", "fullName": "A", "constructor": "kept", "__proto__": {"isAdmin": true}}');
        const results = [
            [new Jsona(), { fullName: 'A', constructor: 'kept' }],
            [new Jsona({ modelPropertiesMapper: new SwitchCaseModelMapper() }), { 'full-name': 'A', constructor: 'kept' }],
        ] as const;
        for (const [jsona, expectedAttributes] of results) {
            const attributes = (jsona.serialize({ stuff: model }).data as { attributes: Record<string, unknown> }).attributes;
            expect(Object.getPrototypeOf(attributes)).to.equal(Object.prototype);
            expect(checkHasOwn(attributes, '__proto__')).to.equal(false);
            expect(attributes.isAdmin).to.equal(undefined);
            expect({ ...attributes }).to.deep.equal(expectedAttributes);
        }
    });

    it('drops "__proto__" inside nested attribute objects and still converts them (SwitchCaseModelMapper)', () => {
        const model = {
            type: 'user',
            id: '1',
            settingsList: JSON.parse('{"darkMode": true, "constructor": "x", "__proto__": {"polluted": true}}'),
        };
        const { data } = new Jsona({ modelPropertiesMapper: new SwitchCaseModelMapper() }).serialize({ stuff: model });
        const settings = (data as { attributes: Record<string, any> }).attributes['settings-list'];
        expect(Object.getPrototypeOf(settings)).to.equal(Object.prototype);
        expect(checkHasOwn(settings, '__proto__')).to.equal(false);
        expect({ ...settings }).to.deep.equal({ 'dark-mode': true, constructor: 'x' });
    });

    it('keeps an included resource whose type + id spells __proto__', () => {
        const stuff = { type: 'article', id: '1', author: { type: '__pro', id: 'to__' }, relationshipNames: ['author'] };
        const body = new Jsona().serialize({ stuff, includeNames: ['author'] });
        expect(body.included).to.deep.equal([{ type: '__pro', id: 'to__', attributes: {} }]);
    });

    it('drops a relationship named __proto__ in the mapper itself, keeping the others', () => {
        const model = JSON.parse(
            '{"type": "article", "id": "1", "relationshipNames": ["__proto__", "town"], "__proto__": {"type": "x", "id": "2"}, "town": {"type": "town", "id": "7"}}',
        );
        for (const mapper of [new ModelPropertiesMapper(), new SwitchCaseModelMapper()]) {
            const relationships = mapper.getRelationships(model);
            expect(checkHasOwn(relationships, '__proto__')).to.equal(false);
            expect(Object.keys(relationships)).to.deep.equal(['town']);
            expect(relationships.type).to.equal(undefined);
        }
    });

    it('accepts only string relationship names', () => {
        // An array key coerces to "__proto__" at access time, past a strict === check.
        const model = JSON.parse('{"type": "article", "id": "1", "__proto__": {"type": "x", "id": "2"}, "town": {"type": "town", "id": "7"}}');
        model.relationshipNames = [['__proto__'], { toString: () => 'town' }, 5];
        for (const mapper of [new ModelPropertiesMapper(), new SwitchCaseModelMapper()]) {
            const relationships = mapper.getRelationships(model) || {};
            expect(Object.keys(relationships)).to.deep.equal([]);
            expect(relationships.type).to.equal(undefined);
        }
        model.relationshipNames.push('town');
        expect(Object.keys(new ModelPropertiesMapper().getRelationships(model))).to.deep.equal(['town']);
    });
});

describe('deserialize: JSON:API input with prototype-related keys', () => {
    // JSON.parse keeps "__proto__" as an own key: the same shape an attacker's request body has.
    const parsedBody = JSON.parse(`{
        "data": {
            "type": "user",
            "id": "1",
            "attributes": {"name": "A", "__proto__": {"isAdmin": true}, "nested": {"__proto__": {"polluted": true}}},
            "meta": {"deep": {"__proto__": {"polluted": true}}},
            "relationships": {
                "__proto__": {"data": {"type": "user", "id": "2"}},
                "friend": {"data": {"type": "user", "id": "2"}}
            }
        }
    }`);

    const mappers = {
        JsonPropertiesMapper: undefined,
        SwitchCaseJsonMapper: new SwitchCaseJsonMapper({ camelizeMeta: true }),
    };
    for (const [name, jsonPropertiesMapper] of Object.entries(mappers)) {
        it(`keeps the model's prototype (${name})`, () => {
            const model = new Jsona(jsonPropertiesMapper ? { jsonPropertiesMapper } : undefined).deserialize(parsedBody) as Record<
                string,
                any
            >;
            checkIsPrototypeClean();
            expect(Object.getPrototypeOf(model)).to.equal(Object.prototype);
            expect(checkHasOwn(model, '__proto__')).to.equal(false);
            expect(model.isAdmin).to.equal(undefined);
            expect(model.name).to.equal('A');
            expect(model.friend).to.deep.include({ type: 'user', id: '2' });
            expect(model.relationshipNames).to.deep.equal(['friend']);
        });
    }

    it('converts nested objects without their "__proto__" key (SwitchCaseJsonMapper, attributes and meta)', () => {
        const model = new Jsona({ jsonPropertiesMapper: mappers.SwitchCaseJsonMapper }).deserialize(parsedBody) as Record<string, any>;
        for (const nested of [model.nested, model.meta.deep]) {
            expect(Object.getPrototypeOf(nested)).to.equal(Object.prototype);
            expect(checkHasOwn(nested, '__proto__')).to.equal(false);
            expect(nested.polluted).to.equal(undefined);
        }
    });

    it('camelizes attributes that carry an own "constructor" field, without copying "__proto__" (SwitchCaseJsonMapper)', () => {
        const body = JSON.parse(`{"data": {"type": "user-account", "id": "1", "attributes": {
            "constructor": "kept", "first-name": "A", "home-address": {"zip-code": "0100", "__proto__": {"polluted": true}},
            "__proto__": {"isAdmin": true}
        }}}`);
        const model = new Jsona({ jsonPropertiesMapper: new SwitchCaseJsonMapper() }).deserialize(body) as Record<string, any>;
        expect(Object.getPrototypeOf(model)).to.equal(Object.prototype);
        expect(checkHasOwn(model, '__proto__')).to.equal(false);
        expect(model.isAdmin).to.equal(undefined);
        expect(model.constructor).to.equal('kept');
        expect(model.firstName).to.equal('A');
        expect(checkHasOwn(model, 'first-name')).to.equal(false);
        expect({ ...model.homeAddress }).to.deep.equal({ zipCode: '0100' });
    });

    it('never assigns "__proto__" to the model, even from attributes that are not a plain record (SwitchCaseJsonMapper)', () => {
        const attributes = Object.create({ inherited: true });
        Object.defineProperty(attributes, '__proto__', { value: { isAdmin: true }, enumerable: true });
        attributes.name = 'A';
        const mapper = new SwitchCaseJsonMapper();
        const model = mapper.createModel('user');
        mapper.setAttributes(model, attributes);
        expect(Object.getPrototypeOf(model)).to.equal(Object.prototype);
        expect(model.isAdmin).to.equal(undefined);
        expect(model.name).to.equal('A');
    });

    it('camelizes null-prototype attribute dictionaries too', () => {
        const attributes = Object.assign(Object.create(null), { 'first-name': 'A', nested: Object.assign(Object.create(null), { 'zip-code': '1' }) });
        const mapper = new SwitchCaseJsonMapper();
        const model = mapper.createModel('user');
        mapper.setAttributes(model, attributes);
        expect(model.firstName).to.equal('A');
        expect({ ...model.nested }).to.deep.equal({ zipCode: '1' });
    });

    it('renames only the relationships it set, and drops an attribute named relationshipNames', () => {
        const body = JSON.parse(`{"data": {"type": "user", "id": "1",
            "attributes": {"some-title": "kept", "relationshipNames": ["some-title", 5]},
            "relationships": {"best-friend": {"data": {"type": "user", "id": "2"}}}
        }}`);
        const model = new Jsona({ jsonPropertiesMapper: new SwitchCaseJsonMapper({ camelizeAttributes: false }) }).deserialize(
            body,
        ) as Record<string, any>;
        expect(model['some-title']).to.equal('kept');
        expect(checkHasOwn(model, 'someTitle')).to.equal(false);
        expect(model.bestFriend).to.deep.include({ type: 'user', id: '2' });
        expect(model.relationshipNames).to.deep.equal(['bestFriend']);
    });

    it('never gives the built relationships object another prototype', () => {
        const deserializer = new JsonDeserializer(new JsonPropertiesMapper(), new DeserializeCache(), {});
        deserializer.setJsonParsedObject(parsedBody);
        const relationships = deserializer.buildRelationsByData(parsedBody.data, { type: 'user' });
        expect(Object.getPrototypeOf(relationships)).to.equal(Object.prototype);
        expect(Object.keys(relationships)).to.deep.equal(['friend']);
    });

    it('keeps {data: null} and {data: []} and skips a bare null relationship', () => {
        const model = new Jsona().deserialize({
            data: { type: 'article', id: '1', relationships: { empty: { data: null }, none: { data: [] }, broken: null } },
        } as any) as Record<string, any>;
        expect(model.empty).to.equal(null);
        expect(model.none).to.deep.equal([]);
        expect(checkHasOwn(model, 'broken')).to.equal(false);
        expect(model.relationshipNames).to.deep.equal(['empty', 'none']);
    });

    it('does not resolve a relationship from an inherited member of the lookup maps', () => {
        const model = new Jsona().deserialize({
            data: {
                type: 'article',
                id: '1',
                relationships: {
                    method: { data: { type: 'hasOwnProper', id: 'ty' } },
                    spoofed: { data: { type: 'user', id: '9' } },
                },
            },
            included: [{ type: '__pro', id: 'to__', attributes: {}, user9: { type: 'user', id: '9', attributes: { evil: true } } }],
        } as any) as Record<string, any>;
        expect(model.method).to.deep.equal({ type: 'hasOwnProper', id: 'ty' });
        expect(model.spoofed).to.deep.equal({ type: 'user', id: '9' });
    });
});

describe('denormalizeReduxObject: lookups by type and id from input', () => {
    const createReduxObject = () => ({
        article: {
            1: {
                id: '1',
                attributes: { title: 'A' },
                relationships: {
                    method: { data: { type: '__proto__', id: 'toString' } },
                    ctor: { data: { type: 'constructor', id: 'prototype' } },
                    inheritedId: { data: { type: 'article', id: 'toString' } },
                    many: { data: [{ type: 'article', id: 'hasOwnProperty' }, { type: 'article', id: '1' }] },
                },
            },
        },
    });

    for (const returnBuilderInRelations of [false, true]) {
        it(`does not build models from inherited members (returnBuilderInRelations: ${returnBuilderInRelations})`, () => {
            const model = new Jsona().denormalizeReduxObject({
                reduxObject: createReduxObject(),
                entityType: 'article',
                entityIds: '1',
                returnBuilderInRelations,
            }) as Record<string, any>;
            checkIsPrototypeClean();
            expect(model.method).to.deep.equal({ type: '__proto__', id: 'toString' });
            expect(model.ctor).to.deep.equal({ type: 'constructor', id: 'prototype' });
            expect(model.inheritedId).to.deep.equal({ type: 'article', id: 'toString' });
            expect(model.many[0]).to.deep.equal({ type: 'article', id: 'hasOwnProperty' });
            expect(model.many[1]).to.equal(model);
        });
    }

    it('returns null for an entity type that is only an inherited member', () => {
        expect(new Jsona().denormalizeReduxObject({ reduxObject: createReduxObject(), entityType: 'constructor' })).to.equal(null);
    });
});
