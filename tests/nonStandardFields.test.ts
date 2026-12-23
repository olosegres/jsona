/**
 * Fields whose model property name Jsona owns or another field already took: attributes and relationships named `type`, `id`, `meta`,
 * `links`, `resourceIdObjMeta`, `relationshipNames` or like the two containers, an attribute and a relationship of one name, and with
 * case conversion two names that convert to one. The built-in mappers keep them in `nonStandardAttributes` /
 * `nonStandardRelationships` under their names in the body, `fieldsRemap` puts them on the model under a name of the application's
 * choice, and serialize gives both back. The model's own `type` and `id` are always the resource's. Identity used inside the library
 * (cache, linkage and `included` lookups, circular links, Redux lookups) comes from the body's resource type and id only, so such a
 * field never makes one resource stand in for another.
 */
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { expect } from 'chai';
import Jsona, {
    JsonPropertiesMapper,
    ModelPropertiesMapper,
    NON_STANDARD_ATTRIBUTES_PROP,
    NON_STANDARD_RELATIONSHIPS_PROP,
    SwitchCaseJsonMapper,
    SwitchCaseModelMapper,
} from '../src';
import type {
    IJsonPropertiesMapper,
    TAnyKeyValueObject,
    TJsonaFieldsRemap,
    TJsonaModel,
    TJsonaRelationships,
    TJsonApiBody,
    TJsonApiData,
    TJsonApiLinks,
    TReduxObject,
    TResourceIdObj,
} from '../src/JsonaTypes';

const mappers = [['JsonPropertiesMapper', () => new JsonPropertiesMapper()], ['SwitchCaseJsonMapper', () => new SwitchCaseJsonMapper()]] as const;

/** Both built-in mapper pairs, each configured with the same fieldsRemap. */
const mapperPairs = [
    ['default mappers', (fieldsRemap?: TJsonaFieldsRemap) => new Jsona({ fieldsRemap })],
    ['switch-case mappers', (fieldsRemap?: TJsonaFieldsRemap) => new Jsona({
        jsonPropertiesMapper: new SwitchCaseJsonMapper({ fieldsRemap }),
        modelPropertiesMapper: new SwitchCaseModelMapper({ fieldsRemap }),
    })],
] as const;

const getResources = (body: TJsonApiBody): TJsonApiData[] => [
    ...(Array.isArray(body.data) ? body.data : [body.data]),
    ...(body.included || []),
];

/** The resources of a body as json-api-normalizer stores them, names unchanged. */
const toReduxObject = (body: TJsonApiBody): TReduxObject => {
    const reduxObject: TReduxObject = {};
    for (const { type, id, attributes, relationships } of getResources(body)) {
        reduxObject[type] ??= {};
        reduxObject[type][id] = { id, attributes, relationships };
    }
    return reduxObject;
};

const denormalize = (jsona: Jsona, body: TJsonApiBody, returnBuilderInRelations: boolean) => {
    const data = body.data as TJsonApiData;
    return jsona.denormalizeReduxObject({
        reduxObject: toReduxObject(body), entityType: data.type, entityIds: String(data.id), returnBuilderInRelations,
    }) as TJsonaModel;
};

type TReader = { name: string, isRedux: boolean, read: (jsona: Jsona, body: TJsonApiBody) => TJsonaModel };

/** Every way to build models: deserialize, and the same resources through the Redux denormalizer, eager and lazy. */
const readers: TReader[] = [
    { name: 'deserialize', isRedux: false, read: (jsona, body) => jsona.deserialize(body) as TJsonaModel },
    { name: 'denormalizeReduxObject', isRedux: true, read: (jsona, body) => denormalize(jsona, body, false) },
    { name: 'denormalizeReduxObject (lazy)', isRedux: true, read: (jsona, body) => denormalize(jsona, body, true) },
];

const kind = { type: 'kind', id: '3', attributes: { label: 'x' } };
const kindModel = { type: 'kind', id: '3', label: 'x' };
const user = { type: 'user', id: '2', attributes: { name: 'b' } };
const userModel = { type: 'user', id: '2', name: 'b' };
const link = ({ type, id }: { type: string, id: string }) => ({ data: { type, id } });

const box = (members: Partial<TJsonApiData>, included: TJsonApiData[] = []): TJsonApiBody => ({
    data: { type: 'box', id: '1', attributes: {}, ...members }, included,
});

/** Each case: a body and the fieldsRemap it is read with; `switchCaseOnly` cases test name conversion. */
type TCase = { name: string, body: TJsonApiBody, fieldsRemap?: TJsonaFieldsRemap, switchCaseOnly?: boolean };

const cases: Record<string, TCase> = {
    typeAndIdAttributes: {
        name: 'attributes named type and id',
        body: box({ attributes: { type: 'line', id: 'x', name: 'a' } }),
    },
    typeAndIdRelationships: {
        name: 'relationships named type and id',
        body: box({ relationships: { type: link(kind), id: { data: null } } }, [kind]),
    },
    attributeAndRelationship: {
        name: 'an attribute and a relationship of one name',
        body: box({ attributes: { author: 'text' }, relationships: { author: link(user) } }, [user]),
    },
    ownNames: {
        name: 'attributes and relationships named like Jsona\'s own lists',
        body: box({
            attributes: { relationshipNames: ['team'], nonStandardAttributes: { a: 1 }, nonStandardRelationships: 'z' },
            relationships: { relationshipNames: link(user), nonStandardAttributes: link(kind), team: link({ type: 'team', id: '4' }) },
        }, [user, kind, { type: 'team', id: '4', attributes: {} }]),
    },
    metaAndLinks: {
        name: 'attributes and relationships named meta, links and resourceIdObjMeta',
        body: box({
            attributes: { meta: { m: 'attribute' }, links: 'attribute', resourceIdObjMeta: 1 },
            meta: { m: 'resource' }, links: { self: '/boxes/1' },
            relationships: { meta: link(user), links: { data: { type: 'kind', id: '3', meta: { n: 1 } } } },
        }, [user, kind]),
    },
    remap: {
        name: 'fieldsRemap of both sections',
        body: box({ attributes: { type: 'line', id: 'x', name: 'a' }, relationships: { type: link(kind) } }, [kind]),
        fieldsRemap: { attributes: { type: 'kind' }, relationships: { type: 'kindModel' } },
    },
    remapOverPlain: {
        name: 'a remap target the body also sends as a plain attribute',
        body: box({ attributes: { name: 'plain', type: 'remapped' } }),
        fieldsRemap: { attributes: { type: 'name' } },
    },
    relationshipRemapOverAttribute: {
        name: 'a relationship remap target the body also sends as an attribute',
        body: box({ attributes: { kindModel: 'attribute' }, relationships: { type: link(kind) } }, [kind]),
        fieldsRemap: { relationships: { type: 'kindModel' } },
    },
    remapNestedKeys: {
        name: 'a remapped attribute with nested keys',
        body: box({ attributes: { type: { 'sub-kind': 1 } } }),
        fieldsRemap: { attributes: { type: 'kind' } },
        switchCaseOnly: true,
    },
    convertedClash: {
        name: 'two names that convert to one',
        body: box({
            attributes: { 'foo-bar': 1, fooBar: 2, 'relationship-names': ['x'] },
            relationships: { 'my-note': link(user), myNote: link(kind), 'relationship-names': link(kind) },
        }, [user, kind]),
        switchCaseOnly: true,
    },
    convertedClashCamelFirst: {
        name: 'two names that convert to one, the converted one first',
        body: box({
            attributes: { fooBar: 1, 'foo-bar': 2 },
            relationships: { myNote: link(kind), 'my-note': link(user) },
        }, [user, kind]),
        switchCaseOnly: true,
    },
    remapBesideConverted: {
        name: 'a remapped field and a plain one whose name converts to it',
        body: box({
            attributes: { 'foo-bar': 'remapped', fooBar: 'plain' },
            relationships: { 'my-note': link(user), myNote: link(kind) },
        }, [user, kind]),
        fieldsRemap: { attributes: { 'foo-bar': 'foo' }, relationships: { 'my-note': 'note' } },
    },
    remapSourceAbsent: {
        name: 'a plain field whose name converts to a remapped one the body does not have',
        body: box({ attributes: { fooBar: 'plain' }, relationships: { myNote: link(kind) } }, [kind]),
        fieldsRemap: { attributes: { 'foo-bar': 'foo' }, relationships: { 'my-note': 'note' } },
    },
};

const read = (createJsona: (fieldsRemap?: TJsonaFieldsRemap) => Jsona, reader: TReader, { body, fieldsRemap }: TCase) =>
    reader.read(createJsona(fieldsRemap), structuredClone(body));

describe('fields kept aside: placement', () => {
    for (const [pairName, createJsona] of mapperPairs) {
        for (const reader of readers) {
            describe(`${pairName}, ${reader.name}`, () => {
                const readCase = (name: keyof typeof cases) => read(createJsona, reader, cases[name]);

                it('attributes named type and id: the model keeps its own, the attributes go aside', () => {
                    expect(readCase('typeAndIdAttributes')).to.deep.equal({ type: 'box', id: '1', name: 'a', nonStandardAttributes: { type: 'line', id: 'x' } });
                });

                it('relationships named type and id: related models aside, not listed in relationshipNames', () => {
                    const model = readCase('typeAndIdRelationships');
                    expect([model.type, model.id, model.relationshipNames]).to.deep.equal(['box', '1', []]);
                    // the Redux denormalizer skips a relationship with data null, as before
                    expect(model.nonStandardRelationships).to.deep.equal(reader.isRedux ? { type: kindModel } : { type: kindModel, id: null });
                });

                it('an attribute and a relationship of one name: the attribute stays, the relationship goes aside', () => {
                    const model = readCase('attributeAndRelationship');
                    expect(model.author).to.equal('text');
                    expect(model.nonStandardRelationships).to.deep.equal({ author: userModel });
                    expect(model.relationshipNames).to.deep.equal([]);
                });

                it('fields named like Jsona\'s own lists go aside; relationshipNames is Jsona\'s', () => {
                    const model = readCase('ownNames');
                    expect(model.relationshipNames).to.deep.equal(['team']);
                    expect(model.nonStandardAttributes).to.deep.equal(cases.ownNames.body.data['attributes']);
                    expect(model.nonStandardRelationships).to.deep.equal({ relationshipNames: userModel, nonStandardAttributes: kindModel });
                });

                it('fields named meta, links and resourceIdObjMeta go aside and the resource\'s own members stay', () => {
                    const model = readCase('metaAndLinks');
                    expect(model.nonStandardAttributes).to.deep.equal({ meta: { m: 'attribute' }, links: 'attribute', resourceIdObjMeta: 1 });
                    expect(Object.keys(model.nonStandardRelationships)).to.deep.equal(['meta', 'links']);
                    if (!reader.isRedux) {
                        expect([model.meta, model.links]).to.deep.equal([{ m: 'resource' }, { self: '/boxes/1' }]);
                        expect((model.nonStandardRelationships.links as TJsonaModel).resourceIdObjMeta).to.deep.equal({ n: 1 });
                    }
                });

                it('fieldsRemap puts remapped fields on the model, never aside', () => {
                    expect(readCase('remap')).to.deep.equal({
                        type: 'box', id: '1', kind: 'line', name: 'a', kindModel, relationshipNames: ['kindModel'], nonStandardAttributes: { id: 'x' },
                    });
                });

                it('a remapped attribute takes its name from a plain one, whatever the order of the body', () => {
                    const model = readCase('remapOverPlain');
                    expect(model.name).to.equal('remapped');
                    expect(model.nonStandardAttributes).to.deep.equal({ name: 'plain' });
                });

                it('a remapped relationship takes its name from a plain attribute', () => {
                    const model = readCase('relationshipRemapOverAttribute');
                    expect(model.kindModel).to.deep.equal(kindModel);
                    expect(model.relationshipNames).to.deep.equal(['kindModel']);
                    expect(model.nonStandardAttributes).to.deep.equal({ kindModel: 'attribute' });
                });

                it('a remap target is never taken by a plain field, even when the remapped one is absent', () => {
                    const model = read(createJsona, reader, { name: '', body: box({ attributes: { kind: 'plain' } }), fieldsRemap: { attributes: { type: 'kind' } } });
                    expect(model).to.deep.equal({ type: 'box', id: '1', nonStandardAttributes: { kind: 'plain' } });
                });

                it('no clash: no container on the model', () => {
                    const model = read(createJsona, reader, {
                        name: '', body: box({ attributes: { name: 'a' }, relationships: { owner: link(user) } }, [user]), fieldsRemap: { attributes: { type: 'kind' } },
                    });
                    expect(model).to.deep.equal({ type: 'box', id: '1', name: 'a', owner: userModel, relationshipNames: ['owner'] });
                    expect(Object.keys(model.owner)).to.not.include.members([NON_STANDARD_ATTRIBUTES_PROP, NON_STANDARD_RELATIONSHIPS_PROP]);
                });

                it('__proto__ as an attribute or relationship is never placed, aside neither', () => {
                    const body = JSON.parse('{"data": {"type": "box", "id": "1", "attributes": {"__proto__": {"isAdmin": true}, "name": "a"}, '
                        + '"relationships": {"__proto__": {"data": {"type": "user", "id": "2"}}}}}');
                    const model = read(createJsona, reader, { name: '', body, fieldsRemap: { attributes: { name: 'title' } } });
                    // the builders drop that relationship, so the model has none
                    expect(model).to.deep.equal({ type: 'box', id: '1', title: 'a' });
                    expect(Object.getPrototypeOf(model)).to.equal(Object.prototype);
                    expect(({} as TAnyKeyValueObject).isAdmin).to.equal(undefined);
                });
            });
        }
    }

    for (const reader of readers) {
        describe(`switch-case mappers, ${reader.name}`, () => {
            const [, createJsona] = mapperPairs[1];

            it('a remapped attribute is named verbatim, its nested keys are converted', () => {
                expect(read(createJsona, reader, cases.remapNestedKeys)).to.deep.equal({ type: 'box', id: '1', kind: { subKind: 1 } });
            });

            it('two names that convert to one: the first keeps it, the second goes aside under its name in the body', () => {
                const model = read(createJsona, reader, cases.convertedClash);
                expect(model.fooBar).to.equal(1);
                expect(model.nonStandardAttributes).to.deep.equal({ fooBar: 2, 'relationship-names': ['x'] });
                expect(model.myNote).to.deep.equal(userModel);
                expect(model.relationshipNames).to.deep.equal(['myNote']);
                expect(model.nonStandardRelationships).to.deep.equal({ myNote: kindModel, 'relationship-names': kindModel });
            });

            it('two names that convert to one, the converted one first: it stays, the other goes aside', () => {
                const model = read(createJsona, reader, cases.convertedClashCamelFirst);
                expect([model.fooBar, model.myNote]).to.deep.equal([1, kindModel]);
                expect(model.nonStandardAttributes).to.deep.equal({ 'foo-bar': 2 });
                expect(model.nonStandardRelationships).to.deep.equal({ 'my-note': userModel });
            });

            it('values kept aside are as sent: no case conversion of nested keys', () => {
                const model = read(createJsona, reader, { name: '', body: box({ attributes: { type: { 'sub-kind': 1 } } }) });
                expect(model.nonStandardAttributes).to.deep.equal({ type: { 'sub-kind': 1 } });
            });

            it('a relationship never takes the converted name of an attribute', () => {
                const model = read(createJsona, reader, { name: '', body: box({ attributes: { 'my-note': 'text' }, relationships: { 'my-note': link(user) } }, [user]) });
                expect(model.myNote).to.equal('text');
                expect(model.nonStandardRelationships).to.deep.equal({ 'my-note': userModel });
            });
        });
    }

    it('a lazy relationship kept aside is built when read, not before', () => {
        const model = denormalize(new Jsona(), cases.typeAndIdRelationships.body, true);
        expect(typeof Object.getOwnPropertyDescriptor(model.nonStandardRelationships, 'type').get).to.equal('function');
        expect(model.nonStandardRelationships.type).to.deep.equal(kindModel);
        expect(Object.getOwnPropertyDescriptor(model.nonStandardRelationships, 'type').value).to.deep.equal(kindModel);
    });

    it('a later setRelationships may replace a relationship, never an attribute', () => {
        const mapper = new JsonPropertiesMapper();
        const model = mapper.createModel('box');
        mapper.setAttributes(model, { note: 'text' });
        mapper.setRelationships(model, { author: { type: 'user', id: '1' } });
        mapper.setRelationships(model, { author: { type: 'user', id: '2' }, note: { type: 'note', id: '1' } });
        expect(model).to.deep.equal({
            type: 'box', note: 'text', author: { type: 'user', id: '2' }, relationshipNames: ['author'],
            nonStandardRelationships: { note: { type: 'note', id: '1' } },
        });
    });

    for (const [mapperName, createMapper] of mappers) {
        it(`a later setAttributes updates an attribute, and a relationship still never replaces it (${mapperName})`, () => {
            const mapper = createMapper();
            const model = mapper.createModel('box');
            mapper.setAttributes(model, { note: 'text', createdAt: '2020' });
            mapper.setAttributes(model, { createdAt: 'converted' });
            mapper.setRelationships(model, { note: { type: 'note', id: '1' }, createdAt: { type: 'date', id: '1' } });
            expect(model).to.deep.equal({
                type: 'box', note: 'text', createdAt: 'converted', relationshipNames: [],
                nonStandardRelationships: { note: { type: 'note', id: '1' }, createdAt: { type: 'date', id: '1' } },
            });
        });

        it(`remembers no attribute names of the models it built (${mapperName})`, () => {
            const mapper = createMapper();
            const model = new Jsona({ jsonPropertiesMapper: mapper }).deserialize(cases.attributeAndRelationship.body) as TJsonaModel;
            expect(model.author).to.equal('text');
            expect(mapper['attributeNamesByModel'].has(model)).to.equal(false);
        });
    }

    it('a mapper that calls super.setAttributes again updates the attribute', () => {
        class DateMapper extends JsonPropertiesMapper {
            setAttributes(model: TJsonaModel, attributes: TAnyKeyValueObject) {
                super.setAttributes(model, attributes);
                if (attributes.createdAt) {
                    super.setAttributes(model, { createdAt: `date ${attributes.createdAt}` });
                }
            }
        }
        const model = new Jsona({ jsonPropertiesMapper: new DateMapper() })
            .deserialize(box({ attributes: { createdAt: '2020', author: 'text' }, relationships: { author: link(user) } }, [user]));
        expect(model).to.deep.equal({
            type: 'box', id: '1', createdAt: 'date 2020', author: 'text', relationshipNames: [], nonStandardRelationships: { author: userModel },
        });
    });

    /** Links and meta hooks that write a field onto the model, one mapper for each. */
    const hookMappers = {
        setRelationshipLinks: class extends JsonPropertiesMapper {
            setRelationshipLinks(model: TJsonaModel, name: string, links: TJsonApiLinks) {
                model[name] = { links };
            }
        },
        setRelationshipMeta: class extends JsonPropertiesMapper {
            // assigned on the instance, as code that patches one mapper does
            setRelationshipMeta = (model: TJsonaModel, name: string, meta: TAnyKeyValueObject) => { model[name] = { meta }; };
        },
    };

    for (const reader of readers) {
        for (const [methodName, HookMapper] of Object.entries(hookMappers)) {
            it(`a field that an own ${methodName} wrote is no attribute: the relationship takes it (${reader.name})`, () => {
                const relationships = {
                    owner: { ...link(user), links: { related: '/owner' }, meta: { n: 1 } }, author: link(user),
                };
                const model = reader.read(
                    new Jsona({ jsonPropertiesMapper: new HookMapper() }),
                    box({ attributes: { author: 'text' }, relationships }, [user]),
                );
                expect([model.owner, model.author]).to.deep.equal([userModel, 'text']);
                expect(model.relationshipNames).to.deep.equal(['owner']);
                expect(model.nonStandardRelationships).to.deep.equal({ author: userModel });
            });
        }
    }

    const writeOwner = (model: TJsonaModel) => {
        if (model.type === 'box') {
            model.owner = null;
        }
    };

    /** The other methods that get the model, one mapper for each: it overrides only that method, which also writes the field `owner`. */
    const fieldWritingMappers = {
        createModel: class extends JsonPropertiesMapper {
            createModel(type: string) {
                const model = super.createModel(type);
                writeOwner(model);
                return model;
            }
        },
        setId: class extends JsonPropertiesMapper {
            setId(model: TJsonaModel, id: string | number) {
                super.setId(model, id);
                writeOwner(model);
            }
        },
        setAttributes: class extends JsonPropertiesMapper {
            setAttributes(model: TJsonaModel, attributes: TAnyKeyValueObject) {
                super.setAttributes(model, attributes);
                writeOwner(model);
            }
        },
        setMeta: class extends JsonPropertiesMapper {
            setMeta(model: TJsonaModel, meta: TAnyKeyValueObject) {
                super.setMeta(model, meta);
                writeOwner(model);
            }
        },
        setLinks: class extends JsonPropertiesMapper {
            setLinks(model: TJsonaModel, links: TJsonApiLinks) {
                super.setLinks(model, links);
                writeOwner(model);
            }
        },
        setResourceIdObjMeta: class extends JsonPropertiesMapper {
            setResourceIdObjMeta(model: TJsonaModel, meta: TResourceIdObj) {
                super.setResourceIdObjMeta(model, meta);
                writeOwner(model);
            }
        },
        setRelationships: class extends JsonPropertiesMapper {
            setRelationships(model: TJsonaModel, relationships: TJsonaRelationships) {
                writeOwner(model);
                super.setRelationships(model, relationships);
            }
        },
    };

    for (const [methodName, FieldWritingMapper] of Object.entries(fieldWritingMappers)) {
        it(`a field that an own ${methodName} wrote is no attribute: the relationship takes it`, () => {
            // the box is a linked resource, so that every method runs for it: setResourceIdObjMeta gets a linkage's meta
            const linkedBox = {
                type: 'box', id: '1', attributes: { author: 'text' }, meta: { m: 1 }, links: { self: '/boxes/1' },
                relationships: { owner: link(user), author: link(user) },
            };
            const { box: model } = new Jsona({ jsonPropertiesMapper: new FieldWritingMapper() }).deserialize({
                data: { type: 'shelf', id: '1', relationships: { box: { data: { type: 'box', id: '1', meta: { n: 1 } } } } },
                included: [linkedBox, user],
            }) as TJsonaModel;
            expect([model.owner, model.author]).to.deep.equal([userModel, 'text']);
            expect(model.relationshipNames).to.deep.equal(['owner']);
            expect(model.nonStandardRelationships).to.deep.equal({ author: userModel });
        });
    }

    class BoxModel {
        [name: string]: unknown;
        owner: unknown = null;
        constructor(public type: string) {}
    }

    /** Calls a built-in mapper it holds instead of extending it; its models are class instances with an initialised field. */
    class WrappingMapper implements IJsonPropertiesMapper {
        constructor(private inner: IJsonPropertiesMapper) {}
        createModel(type: string) { return type === 'box' ? new BoxModel(type) : this.inner.createModel(type); }
        setId(model: TJsonaModel, id: string | number) { this.inner.setId(model, id); }
        setAttributes(model: TJsonaModel, attributes: TAnyKeyValueObject) { this.inner.setAttributes(model, attributes); }
        setMeta(model: TJsonaModel, meta: TAnyKeyValueObject) { this.inner.setMeta(model, meta); }
        setLinks(model: TJsonaModel, links: TJsonApiLinks) { this.inner.setLinks(model, links); }
        setResourceIdObjMeta(model: TJsonaModel, meta: TResourceIdObj) { this.inner.setResourceIdObjMeta(model, meta); }
        setRelationships(model: TJsonaModel, relationships: TJsonaRelationships) { this.inner.setRelationships(model, relationships); }
        setRelationshipLinks() {}
        setRelationshipMeta() {}
    }

    for (const reader of readers) {
        for (const [mapperName, createMapper] of mappers) {
            it(`a mapper that wraps ${mapperName}: a field its model class initialised is no attribute (${reader.name})`, () => {
                const jsona = new Jsona({ jsonPropertiesMapper: new WrappingMapper(createMapper()) });
                const body = box({ attributes: { author: 'text' }, relationships: { owner: link(user), author: link(user) } }, [user]);
                const model = reader.read(jsona, body);
                expect(model).to.be.instanceOf(BoxModel);
                expect([model.owner, model.author]).to.deep.equal([userModel, 'text']);
                expect(model.relationshipNames).to.deep.equal(['owner']);
                expect(model.nonStandardRelationships).to.deep.equal({ author: userModel });
                expect(jsona.serialize({ stuff: model }).data).to.deep.equal(body.data);
            });
        }
    }
});

/** What serialize writes of a body: no resource meta or links, no linkage meta, no relationship links or meta. */
const toSerializedForm = (body: TJsonApiBody, { isRedux }: { isRedux: boolean }) => {
    const toResource = ({ type, id, attributes, relationships }: TJsonApiData) => {
        const resource: TAnyKeyValueObject = { type, id, attributes: attributes ?? {} };
        const serializedRelationships = {};
        for (const [name, relation] of Object.entries(relationships ?? {})) {
            // the Redux denormalizer skips a relationship with data null, as before
            if (relation.data === undefined || (relation.data === null && isRedux)) {
                continue;
            }
            const linkages = relation.data === null ? null : [relation.data].flat().map((linkage) => ({ type: linkage.type, id: linkage.id }));
            serializedRelationships[name] = { data: Array.isArray(relation.data) || linkages === null ? linkages : linkages[0] };
        }
        if (Object.keys(serializedRelationships).length) {
            resource.relationships = serializedRelationships;
        }
        return resource;
    };
    const included = (body.included ?? []).map(toResource);
    return { data: toResource(body.data as TJsonApiData), ...(included.length ? { included } : {}) };
};

const sortIncluded = (body: TJsonApiBody) => ({
    ...body, ...(body.included ? { included: [...body.included].sort((a, b) => `${a.type}${a.id}`.localeCompare(`${b.type}${b.id}`)) } : {}),
});

describe('fields kept aside: round trip, serialize gives every field back under its name in the body', () => {
    for (const [pairName, createJsona] of mapperPairs) {
        for (const reader of readers) {
            describe(`${pairName}, ${reader.name}`, () => {
                for (const testCase of Object.values(cases)) {
                    if (testCase.switchCaseOnly && pairName === 'default mappers') {
                        continue;
                    }
                    it(testCase.name, () => {
                        const jsona = createJsona(testCase.fieldsRemap);
                        const model = reader.read(jsona, structuredClone(testCase.body));
                        const includeNames = Object.keys((testCase.body.data as TJsonApiData).relationships ?? {});
                        const serialized = jsona.serialize({ stuff: model, includeNames });
                        const expected = toSerializedForm(testCase.body, reader);
                        expect(sortIncluded(serialized)).to.deep.equal(sortIncluded(expected as TJsonApiBody));
                    });
                }
            });
        }
    }
});

describe('serialize: models with fields kept aside', () => {
    for (const [pairName, createJsona] of mapperPairs) {
        describe(pairName, () => {
            it('a field of the model wins over a nonStandard entry of the same name', () => {
                const { data } = createJsona().serialize({
                    stuff: {
                        type: 'box', id: '1', name: 'a', author: { type: 'user', id: '1' }, relationshipNames: ['author'],
                        nonStandardAttributes: { name: 'b', type: 'line' },
                        nonStandardRelationships: { author: { type: 'user', id: '2' }, type: { type: 'kind', id: '3' } },
                    },
                });
                expect(data).to.deep.equal({
                    type: 'box', id: '1', attributes: { name: 'a', type: 'line' },
                    relationships: { author: { data: { type: 'user', id: '1' } }, type: { data: { type: 'kind', id: '3' } } },
                });
            });

            it('never sends Jsona\'s own model properties as attributes', () => {
                const { data } = createJsona().serialize({
                    stuff: { type: 'box', id: '1', meta: { m: 1 }, links: { self: '/' }, resourceIdObjMeta: { n: 1 }, nonStandardAttributes: {}, nonStandardRelationships: {} },
                });
                expect(data).to.deep.equal({ type: 'box', id: '1', attributes: {} });
            });

            it('includeNames names a relationship kept aside by its name in the body', () => {
                const { included } = createJsona().serialize({
                    stuff: { type: 'box', id: '1', nonStandardRelationships: { type: { type: 'kind', id: '3', label: 'x' } } }, includeNames: ['type'],
                });
                expect(included).to.deep.equal([kind]);
            });

            it('ignores a container that is not an object, and __proto__ inside one', () => {
                const nonStandardAttributes = JSON.parse('{"__proto__": {"isAdmin": true}, "type": "line"}');
                const { data } = createJsona().serialize({ stuff: { type: 'box', id: '1', nonStandardAttributes, nonStandardRelationships: 'x' as never } });
                expect(data).to.deep.equal({ type: 'box', id: '1', attributes: { type: 'line' } });
                expect(Object.getPrototypeOf((data as TJsonApiData).attributes)).to.equal(Object.prototype);
            });
        });
    }
});

describe('fieldsRemap: invalid configuration throws at construction', () => {
    const constructors = [
        ['Jsona', (fieldsRemap: unknown) => new Jsona({ fieldsRemap: fieldsRemap as TJsonaFieldsRemap })],
        ['JsonPropertiesMapper', (fieldsRemap: unknown) => new JsonPropertiesMapper({ fieldsRemap: fieldsRemap as TJsonaFieldsRemap })],
        ['ModelPropertiesMapper', (fieldsRemap: unknown) => new ModelPropertiesMapper({ fieldsRemap: fieldsRemap as TJsonaFieldsRemap })],
        ['SwitchCaseJsonMapper', (fieldsRemap: unknown) => new SwitchCaseJsonMapper({ fieldsRemap: fieldsRemap as TJsonaFieldsRemap })],
        ['SwitchCaseModelMapper', (fieldsRemap: unknown) => new SwitchCaseModelMapper({ fieldsRemap: fieldsRemap as TJsonaFieldsRemap })],
    ] as const;
    const reservedNames = ['type', 'id', 'relationshipNames', 'nonStandardAttributes', 'nonStandardRelationships', 'meta', 'links', 'resourceIdObjMeta'];
    const invalid: [string, unknown][] = [
        ['not an object', 'kind'], ['null', null], ['an array', []], ['an unknown section', { attribute: { type: 'kind' } }],
        ['a section that is not an object', { attributes: 'kind' }], ['a section that is an array', { relationships: ['kind'] }],
        ['an empty name', { attributes: { type: '' } }], ['a name that is not a string', { attributes: { type: 5 } }],
        ['a null name', { relationships: { type: null } }],
        ['"__proto__" as a field', JSON.parse('{"attributes": {"__proto__": "kind"}}')],
        ['"__proto__" as a literal key, which sets the prototype', { attributes: { __proto__: { type: 'kind' } } }],
        ['"__proto__" as a new name', { relationships: { type: '__proto__' } }],
        ['two fields of one section with one name', { attributes: { type: 'kind', class: 'kind' } }],
        ['fields of both sections with one name', { attributes: { type: 'kind' }, relationships: { type: 'kind' } }],
        ...reservedNames.flatMap((name): [string, unknown][] => [
            [`the attribute name "${name}"`, { attributes: { kind: name } }], [`the relationship name "${name}"`, { relationships: { kind: name } }],
        ]),
    ];

    for (const [constructorName, construct] of constructors) {
        describe(constructorName, () => {
            for (const [label, fieldsRemap] of invalid) {
                it(label, () => {
                    expect(() => construct(fieldsRemap)).to.throw(Error, /fieldsRemap/);
                });
            }

            it('accepts empty sections and any field name as a source', () => {
                for (const fieldsRemap of [undefined, {}, { attributes: {} }, { attributes: { relationshipNames: 'names', meta: 'metaAttribute' } }]) {
                    expect(() => construct(fieldsRemap)).to.not.throw();
                }
            });
        });
    }

    for (const mapperName of ['jsonPropertiesMapper', 'modelPropertiesMapper'] as const) {
        it(`throws with a custom ${mapperName}: fieldsRemap would be ignored`, () => {
            const mapper = mapperName === 'jsonPropertiesMapper' ? new JsonPropertiesMapper() : new ModelPropertiesMapper();
            expect(() => new Jsona({ [mapperName]: mapper, fieldsRemap: { attributes: { type: 'kind' } } })).to.throw(Error, /fieldsRemap/);
        });
    }

    it('copies the configuration: a later change of the object changes nothing', () => {
        const fieldsRemap = { attributes: { type: 'kind' } };
        const jsona = new Jsona({ fieldsRemap });
        fieldsRemap.attributes.type = 'meta';
        expect(jsona.deserialize(box({ attributes: { type: 'line' } }))).to.deep.equal({ type: 'box', id: '1', kind: 'line' });
    });

    it('a remap section is read as own keys only: inherited ones are ignored', () => {
        const attributes = Object.assign(Object.create(null), { type: 'kind' });
        expect(new Jsona({ fieldsRemap: { attributes } }).deserialize(box({ attributes: { type: 'line', toString: 'x' } })))
            .to.deep.equal({ type: 'box', id: '1', kind: 'line', toString: 'x' });
    });
});

describe('custom property mappers', () => {
    /** A mapper written from scratch: it gets the attributes and relationships as the body has them. */
    class RecordingMapper implements IJsonPropertiesMapper {
        calls: unknown[] = [];
        createModel = (type: string): TJsonaModel => ({ type });
        setId = (model: TJsonaModel, id: string | number) => { model.id = id; };
        setAttributes = (_model: TJsonaModel, attributes: TAnyKeyValueObject) => { this.calls.push(['attributes', attributes]); };
        setMeta = () => {};
        setLinks = () => {};
        setResourceIdObjMeta = () => {};
        setRelationships = (_model: TJsonaModel, relationships: TJsonaRelationships) => { this.calls.push(['relationships', Object.keys(relationships)]); };
        setRelationshipLinks = (_model: TJsonaModel, name: string, links: TJsonApiLinks) => { this.calls.push(['links', name, links]); };
        setRelationshipMeta = (_model: TJsonaModel, name: string, meta: TAnyKeyValueObject) => { this.calls.push(['meta', name, meta]); };
    }
    const body = box({
        attributes: { type: 'line', id: 'x' },
        relationships: { type: { ...link(kind), links: { related: '/type' }, meta: { n: 1 } } },
    }, [kind]);

    for (const reader of readers) {
        it(`a mapper from scratch gets type and id inside attributes and the names of the body (${reader.name})`, () => {
            const mapper = new RecordingMapper();
            reader.read(new Jsona({ jsonPropertiesMapper: mapper }), structuredClone(body));
            expect(mapper.calls).to.deep.include.members([
                ['attributes', { type: 'line', id: 'x' }],
                ['links', 'type', { related: '/type' }],
                ['meta', 'type', { n: 1 }],
                ['relationships', ['type']],
            ]);
        });
    }

    it('the links and meta hooks of a built-in mapper get the body\'s name of a remapped or kept-aside relationship', () => {
        const calls: unknown[] = [];
        class LinksMapper extends JsonPropertiesMapper {
            setRelationshipLinks = (_model: TJsonaModel, name: string) => { calls.push(['links', name]); };
            setRelationshipMeta = (_model: TJsonaModel, name: string) => { calls.push(['meta', name]); };
        }
        const relationships = { type: { links: { related: '/type' }, ...link(kind) }, id: { meta: { n: 1 }, ...link(kind) } };
        const model = new Jsona({ jsonPropertiesMapper: new LinksMapper({ fieldsRemap: { relationships: { type: 'kindModel' } } }) })
            .deserialize(box({ relationships }, [kind])) as TJsonaModel;
        expect(calls).to.deep.equal([['links', 'type'], ['meta', 'id']]);
        expect(model.kindModel).to.deep.equal(kindModel);
        expect(model.nonStandardRelationships).to.deep.equal({ id: kindModel });
    });

    it('still ignores a value under relationships that is no relationship', () => {
        const model = new Jsona().deserialize({ data: { type: 'box', id: '1', relationships: { type: 'line', id: 7 } } } as never);
        expect(model).to.deep.equal({ type: 'box', id: '1' });
    });
});

describe('no warning for fields kept aside', () => {
    let warn: ReturnType<typeof mock.method>;

    beforeEach(() => {
        warn = mock.method(console, 'warn', () => {});
    });

    afterEach(() => {
        warn.mock.restore();
    });

    it('prints nothing for any of the cases', () => {
        for (const [, createJsona] of mapperPairs) {
            for (const reader of readers) {
                for (const testCase of Object.values(cases)) {
                    createJsona(testCase.fieldsRemap).serialize({ stuff: read(createJsona, reader, testCase) });
                }
            }
        }
        expect(warn.mock.callCount()).to.equal(0);
    });
});

describe('a field named type or id never makes one resource stand in for another', () => {
    for (const [mapperName, createMapper] of mappers) {
        describe(mapperName, () => {
            const jsona = new Jsona({ jsonPropertiesMapper: createMapper() });
            const forged = { type: 'person', id: '7', attributes: { type: 'admin', id: '1', name: 'forged' } };
            const linkToAdmin = { type: 'article', id: '1', relationships: { author: { data: { type: 'admin', id: '1' } } } };
            const admin = { type: 'admin', id: '1', attributes: { name: 'real' } };

            for (const [label, included] of [['before', [forged, admin]], ['after', [admin, forged]]] as const) {
                it(`a linkage finds the real resource when the forged one is included ${label} it`, () => {
                    const model = jsona.deserialize({ data: linkToAdmin, included: [...included] }) as TJsonaModel;
                    expect(model.author).to.deep.equal({ type: 'admin', id: '1', name: 'real' });
                });
            }

            for (const preferNestedDataFromData of [false, true]) {
                it(`a linkage to an absent resource never finds the forged one (preferNestedDataFromData=${preferNestedDataFromData})`, () => {
                    for (const body of [{ data: linkToAdmin, included: [forged] }, { data: [forged, linkToAdmin] }]) {
                        const result = jsona.deserialize(body, { preferNestedDataFromData });
                        const article = Array.isArray(result) ? result[1] : result;
                        expect(article.author).to.deep.equal({ type: 'admin', id: '1' });
                    }
                });
            }

            it('the cache keeps both resources apart, whichever is built first', () => {
                const author = { data: { type: 'person', id: '7' } };
                const owner = { data: { type: 'admin', id: '1' } };
                for (const relationships of [{ author, owner }, { owner, author }]) {
                    const data = [1, 2].map((id) => ({ type: 'article', id, relationships }));
                    const models = jsona.deserialize({ data, included: [forged, admin] }) as TJsonaModel[];
                    for (const model of models) {
                        expect([model.author.name, model.owner.name]).to.deep.equal(['forged', 'real']);
                    }
                    // a cache hit for the linked resource itself: its own key still works
                    expect(models[0].author).to.equal(models[1].author);
                }
            });

            it('two resources of one list stay two models when one claims the type and id of the other', () => {
                const names = (models: unknown) => (models as TJsonaModel[]).map((model) => model.name);
                expect(names(jsona.deserialize({ data: [admin, forged] }))).to.deep.equal(['real', 'forged']);
                expect(names(jsona.deserialize({ data: [forged, admin] }))).to.deep.equal(['forged', 'real']);

                const reduxObject = { admin: { 1: admin, 7: forged } };
                for (const entityIds of [['1', '7'], ['7', '1']]) {
                    const models = jsona.denormalizeReduxObject({ reduxObject, entityType: 'admin', entityIds });
                    expect(names(models)).to.deep.equal(entityIds.map((id) => (id === '1' ? 'real' : 'forged')));
                }
            });

            it('circular links close on the resource the body declares', () => {
                const link = (id: string) => ({ data: { type: 'node', id } });
                const model = jsona.deserialize({
                    data: { type: 'node', id: '1', attributes: { id: '2', name: 'one' }, relationships: { next: link('2') } },
                    included: [{ type: 'node', id: '2', attributes: { id: '1', name: 'two' }, relationships: { next: link('1') } }],
                }) as TJsonaModel;
                expect([model.name, model.next.name, model.next.next.name]).to.deep.equal(['one', 'two', 'one']);
                expect(model.next.next.next).to.equal(model.next);
            });

            for (const returnBuilderInRelations of [false, true]) {
                it(`denormalizeReduxObject resolves every relation by the store's keys (lazy=${returnBuilderInRelations})`, () => {
                    const link = (id: string) => ({ data: { type: 'node', id } });
                    const model = jsona.denormalizeReduxObject({
                        reduxObject: {
                            node: {
                                1: { id: '1', attributes: { id: '2', name: 'one' }, relationships: { next: link('2'), missing: { data: { type: 'admin', id: '1' } } } },
                                2: { id: '2', attributes: { id: '1', type: 'admin', name: 'two' }, relationships: { next: link('1') } },
                            },
                        },
                        entityType: 'node', entityIds: '1', returnBuilderInRelations,
                    }) as TJsonaModel;
                    expect([model.name, model.next.name]).to.deep.equal(['one', 'two']);
                    expect(model.next.next).to.equal(model);
                    expect(model.missing).to.deep.equal({ type: 'admin', id: '1' });
                });
            }
        });
    }

    it('the work limit counts linkages of a relationship named type like any other', () => {
        const link = { type: 'item', id: '1' };
        const body = {
            data: { type: 'list', id: '1', relationships: { items: { data: Array.from({ length: 1000 }, (_, n) => ({ ...link, meta: { n } })) } } },
            included: [{ ...link, relationships: { type: { data: Array.from({ length: 2000 }, () => ({ type: 'tag', id: '1' })) } } }],
        };
        expect(() => new Jsona().deserialize(body)).to.throw(Error, /repeated models exceed the work limit/);
    });

    it('validates the linkages of a relationship named id like any other', () => {
        const body = { data: { type: 'box', id: '1', relationships: { id: { data: { type: 'box', id: { $ne: null } } } } } };
        expect(() => new Jsona().deserialize(body as never)).to.throw(Error, /^Jsona can not deserialize, "id"/);
    });
});
