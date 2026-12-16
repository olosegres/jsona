/**
 * Prototype pollution and prototype poisoning through keys that come from input (GitHub issue #72 and the audit that followed it):
 * include paths, JSON:API member names, `type` + `id` lookups, redux-object lookups.
 */
import { afterEach, describe, it } from 'node:test';
import { expect } from 'chai';
import Jsona from '../src';
import { JsonDeserializer, JsonPropertiesMapper, SwitchCaseJsonMapper, SwitchCaseModelMapper } from '../src';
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

afterEach(() => {
    for (const name of pollutedNames) {
        delete (Object.prototype as Record<string, unknown>)[name];
    }
    Object.prototype.toString = originalToString;
});

const article = {
    type: 'article',
    id: '1',
    title: 'Hello',
    town: { type: 'town', id: '7', name: 'Tbilisi' },
    relationshipNames: ['town'],
};

describe('serialize: includeNames (issue #72)', () => {
    for (const path of ['__proto__.pp', '__proto__.toString', 'constructor.prototype.x', 'town.__proto__.pp', 'prototype.x']) {
        it(`does not touch Object.prototype through "${path}"`, () => {
            new Jsona().serialize({ stuff: article, includeNames: [path] });
            checkIsPrototypeClean();
        });
    }

    it('keeps the safe include paths next to an unsafe one', () => {
        const body = new Jsona().serialize({ stuff: article, includeNames: ['__proto__.pp', 'town'] });
        checkIsPrototypeClean();
        expect(body.included).to.deep.equal([{ type: 'town', id: '7', attributes: { name: 'Tbilisi' } }]);
    });

    it('builds the include tree without prototype-related names, on null-prototype nodes', () => {
        const tree = Object.create(null);
        for (const chain of ['town.country', '__proto__.pp', 'constructor.prototype.x', 'town.prototype']) {
            createIncludeNamesTree(chain, tree);
        }
        checkIsPrototypeClean();
        expect(Object.keys(tree)).to.deep.equal(['town']);
        expect(Object.keys(tree.town)).to.deep.equal(['country']);
        expect(Object.getPrototypeOf(tree.town)).to.equal(null);
    });

    it('reads only own nodes of a caller-supplied plain tree', () => {
        const tree = {};
        createIncludeNamesTree('toString.x', tree);
        createIncludeNamesTree('hasOwnProperty.x', tree);
        expect(Object.prototype.hasOwnProperty.call(Object.prototype.toString, 'x')).to.equal(false);
        expect(Object.prototype.hasOwnProperty.call(Object.prototype.hasOwnProperty, 'x')).to.equal(false);
        expect(Object.keys(tree)).to.deep.equal(['toString', 'hasOwnProperty']);
    });

    it('ignores a prototype-related name in an include tree passed as an object', () => {
        const includeTree = JSON.parse('{"__proto__": {"pp": null}, "constructor": null, "town": null}');
        const body = new Jsona().serialize({ stuff: article, includeNames: includeTree });
        checkIsPrototypeClean();
        expect(body.included).to.have.length(1);
    });
});

describe('serialize: models with prototype-related keys', () => {
    it('does not give the output attributes an attacker prototype', () => {
        const model = JSON.parse('{"type": "user", "id": "1", "name": "A", "__proto__": {"isAdmin": true}}');
        for (const jsona of [new Jsona(), new Jsona({ modelPropertiesMapper: new SwitchCaseModelMapper() })]) {
            const { data } = jsona.serialize({ stuff: model });
            const attributes = (data as { attributes: Record<string, unknown> }).attributes;
            expect(Object.getPrototypeOf(attributes)).to.equal(Object.prototype);
            expect(attributes.isAdmin).to.equal(undefined);
            expect(attributes).to.deep.equal({ name: 'A' });
        }
    });

    it('drops "__proto__" inside nested attribute objects (SwitchCaseModelMapper)', () => {
        const model = { type: 'user', id: '1', settingsList: JSON.parse('{"darkMode": true, "__proto__": {"polluted": true}}') };
        const { data } = new Jsona({ modelPropertiesMapper: new SwitchCaseModelMapper() }).serialize({ stuff: model });
        const settings = (data as { attributes: Record<string, any> }).attributes['settings-list'];
        expect(Object.getPrototypeOf(settings)).to.equal(Object.prototype);
        expect(settings.polluted).to.equal(undefined);
        expect(settings).to.deep.equal({ 'dark-mode': true });
    });

    it('keeps an included resource whose type + id spells __proto__', () => {
        const stuff = { type: 'article', id: '1', author: { type: '__pro', id: 'to__' }, relationshipNames: ['author'] };
        const body = new Jsona().serialize({ stuff, includeNames: ['author'] });
        expect(body.included).to.deep.equal([{ type: '__pro', id: 'to__', attributes: {} }]);
    });

    it('does not let a relationship named __proto__ change the relationships object', () => {
        const stuff = JSON.parse('{"type": "article", "id": "1", "relationshipNames": ["__proto__"], "__proto__": {"type": "x", "id": "2"}}');
        const { data } = new Jsona().serialize({ stuff });
        expect((data as Record<string, unknown>).relationships).to.equal(undefined);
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
            expect(model.isAdmin).to.equal(undefined);
            expect(model.name).to.equal('A');
            expect(model.nested.polluted).to.equal(undefined);
            expect(model.meta.deep.polluted).to.equal(undefined);
            expect(model.friend).to.deep.include({ type: 'user', id: '2' });
            expect(model.relationshipNames).to.deep.equal(['friend']);
        });
    }

    it('never gives the built relationships object another prototype', () => {
        const deserializer = new JsonDeserializer(new JsonPropertiesMapper(), new DeserializeCache(), {});
        deserializer.setJsonParsedObject(parsedBody);
        const relationships = deserializer.buildRelationsByData(parsedBody.data, { type: 'user' });
        expect(Object.getPrototypeOf(relationships)).to.equal(Object.prototype);
        expect(Object.keys(relationships)).to.deep.equal(['friend']);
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
    it('does not build models from inherited members of the redux object', () => {
        const reduxObject = {
            article: {
                1: {
                    id: '1',
                    attributes: { title: 'A' },
                    relationships: {
                        method: { data: { type: '__proto__', id: 'toString' } },
                        ctor: { data: { type: 'constructor', id: 'prototype' } },
                    },
                },
            },
        };
        const model = new Jsona().denormalizeReduxObject({ reduxObject, entityType: 'article', entityIds: '1' }) as Record<
            string,
            any
        >;
        checkIsPrototypeClean();
        expect(model.method).to.deep.equal({ type: '__proto__', id: 'toString' });
        expect(model.ctor).to.deep.equal({ type: 'constructor', id: 'prototype' });
        expect(new Jsona().denormalizeReduxObject({ reduxObject, entityType: 'constructor' })).to.equal(null);
    });
});
