/**
 * Untrusted bodies: bound repeated mapping, validate identifiers, avoid ambiguous keys,
 * and keep whole models and parser excerpts out of diagnostics.
 * Prototype keys (`__proto__`, `constructor`) are covered in prototypePollution.test.ts. Loose but harmless input (null or [] for an
 * object, a missing type) must keep its 1.14.0 result: baselineCompatibility.test.ts.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { expect } from 'chai';
import Jsona, { JsonDeserializer, JsonPropertiesMapper, SwitchCaseJsonMapper } from '../src';
import { DeserializeCache } from '../src/cache';
import type { TJsonaModel, TJsonApiData } from '../src/JsonaTypes';

const deserializeErrorPattern = /^Jsona can not deserialize/;

/** The default mapper, counting the models it creates: a structural measure of the work, steady under any machine load. */
class CountingJsonMapper extends JsonPropertiesMapper {
    constructor(private limit = Infinity) { super(); }
    createdModels = 0;

    createModel(type: string): TJsonaModel {
        this.createdModels += 1;
        if (this.createdModels > this.limit) throw new Error('model limit exceeded');
        return super.createModel(type);
    }
}

/** Entity `n<i>` links `n<i+1>` twice; `id` is the same value (or absent) for every entity. */
const createDoublingChain = (depth: number, id: unknown) => {
    const withId = (entity: Record<string, unknown>) => (id === undefined ? entity : { ...entity, id });
    const entities = [];
    for (let i = 0; i <= depth; i++) {
        const next = withId({ type: `n${i + 1}` });
        entities.push(withId({
            type: `n${i}`,
            attributes: { level: i },
            ...(i < depth ? { relationships: { left: { data: next }, right: { data: next } } } : {}),
        }));
    }
    return { data: entities[0], included: entities.slice(1) };
};

describe('deserialize: work stays proportional to the body', () => {
    for (const [label, id] of [['without id', undefined], ['with id 0', 0], ['with id ""', '']] as const) {
        it(`builds each entity once when every entity ${label} links the next one twice`, () => {
            const mapper = new CountingJsonMapper();
            const model = new Jsona({ jsonPropertiesMapper: mapper }).deserialize(createDoublingChain(14, id)) as TJsonaModel;

            expect(mapper.createdModels).to.equal(15);
            expect(model.left).to.equal(model.right);
            expect(model.left.left.level).to.equal(2);
        });

        it(`builds only 31 models for a serialized 30-level doubling body ${label}`, () => {
            const body = JSON.stringify(createDoublingChain(30, id));
            expect(body.length).to.be.below(6000);
            const mapper = new CountingJsonMapper(31);
            const model = new Jsona({ jsonPropertiesMapper: mapper }).deserialize(body) as TJsonaModel;
            expect(mapper.createdModels).to.equal(31);
            expect(model.left).to.equal(model.right);
            expect(model.left.left.level).to.equal(2);
        });

        it(`resolves an entity ${label} that links itself`, () => {
            const self = id === undefined ? { type: 'node' } : { type: 'node', id };
            const model = new Jsona().deserialize({
                data: { ...self, attributes: { name: 'root' }, relationships: { parent: { data: self } } },
            } as never) as TJsonaModel;

            expect(model.parent).to.equal(model);
        });
    }

    it('still builds a separate model for each linkage meta of the same resource', () => {
        const model = new Jsona().deserialize({
            data: {
                type: 'list', id: '1',
                relationships: { items: { data: [{ type: 'item', id: '1', meta: { position: 1 } }, { type: 'item', id: '1', meta: { position: 2 } }] } },
            },
            included: [{ type: 'item', id: '1', attributes: { name: 'first' } }],
        }) as TJsonaModel;

        expect(model.items.map((item) => item.resourceIdObjMeta)).to.deep.equal([{ position: 1 }, { position: 2 }]);
        expect(model.items[0]).to.not.equal(model.items[1]);
    });

    it('rejects a body that links one wide resource through thousands of different linkage metas', () => {
        const attributes = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`a${i}`, i]));
        const mapper = new CountingJsonMapper();
        const body = {
            data: {
                type: 'list', id: '1',
                relationships: { items: { data: Array.from({ length: 2000 }, (_, i) => ({ type: 'item', id: '1', meta: { n: i } })) } },
            },
            included: [{ type: 'item', id: '1', attributes }],
        };

        // 4 million copied fields; the floor allows about 2 million, half a second
        expect(() => new Jsona({ jsonPropertiesMapper: mapper }).deserialize(body)).to.throw(Error, deserializeErrorPattern);
        expect(mapper.createdModels).to.be.below(1100);
    });

    it('rejects a body whose resource with thousands of linkages is linked through thousands of different metas', () => {
        const body = {
            data: {
                type: 'list', id: '1',
                relationships: { items: { data: Array.from({ length: 1000 }, (_, i) => ({ type: 'item', id: '1', meta: { n: i } })) } },
            },
            included: [{ type: 'item', id: '1', relationships: { tags: { data: Array.from({ length: 2000 }, () => ({ type: 'tag', id: '1' })) } } }],
        };

        expect(() => new Jsona().deserialize(body)).to.throw(Error, deserializeErrorPattern);
    });

    const longMeta = { note: 'x'.repeat(50000) };
    const list = (items: object[]) => ({ type: 'list', id: '1', relationships: { items: { data: items } } });
    const bodiesWithOneLongMeta = [
        ['a resource', {
            data: list(Array.from({ length: 2000 }, () => ({ type: 'item', id: '1' }))),
            included: [{ type: 'item', id: '1', meta: longMeta, attributes: { name: 'first' } }],
        }],
        // id 0 is never cached, so every one of the 1000 models of the item looks the tag up by its linkage meta
        ['a linkage in a resource built many times', {
            data: list(Array.from({ length: 1000 }, (_, n) => ({ type: 'item', id: '1', meta: { n } }))),
            included: [
                { type: 'item', id: '1', relationships: { tag: { data: { type: 'tag', id: 0, meta: longMeta } } } },
                { type: 'tag', id: 0, attributes: { name: 'first' } },
            ],
        }],
    ] as const;
    for (const [label, body] of bodiesWithOneLongMeta) {
        it(`serializes the meta of ${label} once, however many linkages reach it`, () => {
            const originalStringify = JSON.stringify;
            let stringifiedLength = 0;
            JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
                const result = originalStringify(...args);
                stringifiedLength += result?.length ?? 0;
                return result;
            }) as typeof JSON.stringify;

            try {
                new Jsona().deserialize(body as never);
            } finally {
                JSON.stringify = originalStringify;
            }

            expect(stringifiedLength).to.be.below(5 * originalStringify(longMeta).length);
        });
    }

    it('skips empty entries of data and included instead of failing on them', () => {
        const model = new Jsona().deserialize({
            data: [null, { type: 'article', id: '1', relationships: { author: { data: { type: 'person', id: '2' } } } }],
            included: [null, { type: 'person', id: '2', attributes: { name: 'first author' } }],
        } as never) as TJsonaModel[];

        expect(model[0].author).to.deep.equal({ type: 'person', id: '2', name: 'first author' });
    });
});

describe('deserialize: type and id follow JSON:API', () => {
    const mappers = [['JsonPropertiesMapper', () => new JsonPropertiesMapper()], ['SwitchCaseJsonMapper', () => new SwitchCaseJsonMapper()]] as const;

    for (const [mapperName, createMapper] of mappers) {
        describe(mapperName, () => {
            const deserialize = (body: unknown) => new Jsona({ jsonPropertiesMapper: createMapper() }).deserialize(body as never) as TJsonaModel;

            // More on fields kept aside: tests/nonStandardFields.test.ts

            it('keeps the resource id and type when attributes carry id and type, and keeps the forged values aside', () => {
                const model = deserialize({ data: { type: 'comment', id: '5', attributes: { type: 'admin', id: { $ne: null }, text: 'hi' } } });
                expect(model).to.deep.equal({ type: 'comment', id: '5', text: 'hi', nonStandardAttributes: { type: 'admin', id: { $ne: null } } });
            });

            it('keeps relationships named id and type aside, out of the list of relationship names', () => {
                const model = deserialize({
                    data: {
                        type: 'comment', id: '5',
                        relationships: { id: { data: { type: 'comment', id: '999' } }, type: { data: { type: 'role', id: '1' } } },
                    },
                });
                expect(model.id).to.equal('5');
                expect(model.type).to.equal('comment');
                expect(model.relationshipNames).to.deep.equal([]);
                expect(Object.keys(model.nonStandardRelationships)).to.deep.equal(['id', 'type']);
            });

            it('keeps an attribute named like the list of relationship names aside', () => {
                const name = mapperName === 'SwitchCaseJsonMapper' ? 'relationship-names' : 'relationshipNames';
                const model = deserialize({
                    data: {
                        type: 'person', id: '1', attributes: { [name]: ['email'], email: 'a@example.com' },
                        relationships: { team: { data: { type: 'team', id: '2' } } },
                    },
                });
                expect(model.relationshipNames).to.deep.equal(['team']);
                expect(model.email).to.equal('a@example.com');
                expect(model.nonStandardAttributes).to.deep.equal({ [name]: ['email'] });
            });

            it('keeps the list of relationship names when a relationship would replace it', () => {
                const name = mapperName === 'SwitchCaseJsonMapper' ? 'relationship-names' : 'relationshipNames';
                const model = deserialize({
                    data: {
                        type: 'person', id: '1',
                        relationships: { [name]: { data: { type: 'tag', id: '3' } }, team: { data: { type: 'team', id: '2' } } },
                    },
                });
                expect(model.relationshipNames).to.deep.equal(['team']);
                expect(model.nonStandardRelationships).to.deep.equal({ [name]: { type: 'tag', id: '3' } });
            });

            for (const [label, id] of [
                ['an object', { $ne: null }], ['an object with its own toString', { $ne: null, toString: () => '1' }], ['an array', ['1']],
                ['an object without prototype', Object.assign(Object.create(null), { $ne: null })],
                ['an object of another realm', runInNewContext('({ $ne: null })')], ['a Map', new Map([['$ne', null]])],
            ] as const) {
                it(`rejects ${label} as a resource id`, () => {
                    expect(() => deserialize({ data: { type: 'comment', id } })).to.throw(Error, deserializeErrorPattern);
                });

                it(`rejects ${label} as a linkage id`, () => {
                    const body = { data: { type: 'comment', id: '1', relationships: { author: { data: { type: 'person', id } } } } };
                    expect(() => deserialize(body)).to.throw(Error, deserializeErrorPattern);
                });

                it(`rejects ${label} as a linkage id inside an included resource`, () => {
                    const body = {
                        data: { type: 'comment', id: '1', relationships: { author: { data: { type: 'person', id: '2' } } } },
                        included: [{ type: 'person', id: '2', attributes: { name: 'A' }, relationships: { team: { data: { type: 'team', id } } } }],
                    };
                    expect(() => deserialize(body)).to.throw(Error, deserializeErrorPattern);
                });
            }

            for (const [label, type] of [['an object', { a: 1 }], ['an array', ['a']], ['a class instance', new Date()]] as const) {
                it(`rejects a resource type that is ${label} with a clear error`, () => {
                    expect(() => deserialize({ data: { type, id: '1' } })).to.throw(Error, deserializeErrorPattern);
                });

                it(`rejects a linkage type that is ${label} with a clear error`, () => {
                    const body = { data: { type: 'comment', id: '1', relationships: { author: { data: { type, id: '2' } } } } };
                    expect(() => deserialize(body)).to.throw(Error, deserializeErrorPattern);
                });
            }

            it('accepts numeric ids, a resource without id and a null id as before', () => {
                expect(deserialize({ data: { type: 'comment', id: 7 } })).to.deep.equal({ type: 'comment', id: 7 });
                expect(deserialize({ data: { type: 'comment', attributes: { text: 'new' } } })).to.deep.equal({ type: 'comment', id: undefined, text: 'new' });
                expect(deserialize({ data: { type: 'comment', id: null } })).to.deep.equal({ type: 'comment', id: null });
            });
        });
    }

    describe('denormalizeReduxObject', () => {
        it('keeps the entity id and type when attributes carry id and type, and keeps a relationship named id aside', () => {
            const model = new Jsona().denormalizeReduxObject({
                reduxObject: {
                    comment: { 5: { id: '5', attributes: { id: '999', type: 'admin', text: 'hi' }, relationships: { id: { data: { type: 'comment', id: '5' } } } } },
                } as never,
                entityType: 'comment',
                entityIds: '5',
            }) as TJsonaModel;

            expect(model).to.deep.include({ type: 'comment', id: '5', text: 'hi', nonStandardAttributes: { id: '999', type: 'admin' }, relationshipNames: [] });
            expect(model.nonStandardRelationships.id).to.equal(model);
        });

        it('rejects an entity whose id is an object', () => {
            const reduxObject = { comment: { 5: { id: { $ne: null } } } } as never;
            expect(() => new Jsona().denormalizeReduxObject({ reduxObject, entityType: 'comment', entityIds: '5' })).to.throw(Error, /^Jsona can not denormalize/);
        });
    });
});

describe('repeated mapping and model identity', () => {
    /** So little work that an accounting regression cannot allocate a large graph in the test. */
    const almostNothing = { repeatedModelsWorkLimit: 16 };
    const item = { type: 'item', id: '1' };
    const list = (payload: object, distinct = true) => ({
        data: { type: 'list', id: '1', relationships: { items: { data: [item, distinct ? { ...item, meta: { n: 1 } } : item] } } },
        included: [{ ...item, ...payload }],
    });
    const nested = { outer: { values: Array(32).fill(0) } };
    it('charges for every array slot even when null entries are skipped', () => {
        const body = list({ relationships: { tags: { data: Array(32).fill(null) } } });
        expect(() => new Jsona().deserialize(body, almostNothing)).to.throw(Error, deserializeErrorPattern);
    });
    for (const [label, payload, distinct] of [
        ['empty arrays', { relationships: Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`r${i}`, { data: [] }])) }, true],
        ['nested attributes', { attributes: nested }, true],
        ['converted key text', { attributes: { ['long-name'.repeat(120)]: 1 } }, true],
        ['nested meta', { attributes: {}, meta: nested }, true],
        ['meta without attributes or relationships', { meta: nested }, false],
        ['nested linkage keys', { relationships: { tag: { data: { type: 'tag', id: 'x'.repeat(64 * 16) } } } }, true],
    ] as const) {
        it(`charges for ${label} before mapping another copy`, () => {
            const jsona = new Jsona({ jsonPropertiesMapper: new SwitchCaseJsonMapper({ camelizeMeta: true }) });
            expect(() => jsona.deserialize(list(payload, distinct), almostNothing)).to.throw(Error, /repeated models exceed the work limit/);
        });
    }
    it('charges for each character of string attributes, which become fields', () => {
        const jsona = new Jsona({ jsonPropertiesMapper: new SwitchCaseJsonMapper() });
        expect(() => jsona.deserialize(list({ attributes: 'x'.repeat(32) }), almostNothing)).to.throw(Error, /repeated models exceed the work limit/);
    });
    for (const [label, tag, work] of [['a model already built', { type: 'tag', id: '1', attributes: { name: 'a' } }, 12], ['a new model', null, 82]] as const) {
        it(`charges a linkage that leads to ${label} the same, however long its meta`, () => {
            const tags = Array.from({ length: 5 }, () => ({ type: 'tag', id: '1', meta: { text: 'x'.repeat(500) } }));
            const body = list({ relationships: { tags: { data: tags } } });
            if (tag) body.included.push(tag as never);
            // the copy itself, the relationship (6), five array slots, and 14 more for each new model
            expect(() => new Jsona().deserialize(body, { repeatedModelsWorkLimit: work })).to.not.throw();
            expect(() => new Jsona().deserialize(body, { repeatedModelsWorkLimit: work - 1 })).to.throw(Error, /repeated models exceed the work limit/);
        });
    }
    it('refuses repeated work when the limit is not a number, and allows any with Infinity', () => {
        const body = list({ attributes: { a: 1 } });
        expect(() => new Jsona().deserialize(body, { repeatedModelsWorkLimit: NaN })).to.throw(Error, /repeated models exceed the work limit/);
        const wide = list({ attributes: Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`a${i}`, i])) });
        wide.data.relationships.items.data = Array.from({ length: 2000 }, (_, n) => ({ ...item, meta: { n } }));
        expect(() => new Jsona().deserialize(wide)).to.throw(Error, /repeated models exceed the work limit/);
        expect((new Jsona().deserialize(wide, { repeatedModelsWorkLimit: Infinity }) as TJsonaModel).items).to.have.length(2000);
    });
    it('does not charge for nested values passed through by reference', () => {
        const model = new Jsona().deserialize(list({ attributes: nested, meta: nested }), almostNothing) as TJsonaModel;
        expect(model.items[0].outer).to.equal(model.items[1].outer);
    });
    for (const reverse of [false, true]) {
        it(`keeps primary and related models independent (reverse=${reverse})`, () => {
            const primary = { ...item, attributes: { label: 'original' }, relationships: { self: { data: item } } };
            const data = [list({}, false).data, primary];
            const models = new Jsona().deserialize({ data: reverse ? data.reverse() : data }) as TJsonaModel[];
            const [root, target] = reverse ? models.reverse() : models;
            const [first, second] = root.items;
            first.label = 'edited';
            expect(target.label).to.equal('original');
            expect(first).to.equal(second);
            expect(target.self).to.equal(first);
            expect(first.self).to.equal(first);
        });
    }
    it('keeps fresh models for resources with no attributes or relationships', () => {
        const model = new Jsona().deserialize(list({}, false)) as TJsonaModel;
        expect(model.items[0]).not.to.equal(model.items[1]);
    });
});

describe('repeated links cost little and the allowance follows the work', () => {
    /** One item reached through `metas` links with different meta; it links `width` resources nobody included. */
    const createFanOut = (metas: number, width: number, type = 't') => ({
        data: { type: 'l', id: '1', relationships: { i: { data: Array.from({ length: metas }, (_, n) => ({ type: 'i', id: '1', meta: { n } })) } } },
        included: [{ type: 'i', id: '1', relationships: { t: { data: Array.from({ length: width }, (_, j) => ({ type, id: j.toString() })) } } }],
    });

    it('looks every link up at most twice, however often its resource is built again', () => {
        let lookups = 0;
        class CountingDeserializer extends JsonDeserializer {
            buildDataFromIncludedOrData(id: string | number, type: string) {
                lookups += 1;
                return super.buildDataFromIncludedOrData(id, type);
            }
        }
        const originalStringify = JSON.stringify;
        let stringifyCalls = 0;
        JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
            stringifyCalls += 1;
            return originalStringify(...args);
        }) as typeof JSON.stringify;
        let model: TJsonaModel;
        try {
            model = new Jsona({ JsonDeserializer: CountingDeserializer }).deserialize(createFanOut(400, 400), { repeatedModelsWorkLimit: Infinity }) as TJsonaModel;
        } finally {
            JSON.stringify = originalStringify;
        }
        expect(model.i).to.have.length(400);
        expect(model.i[399].t).to.have.length(400);
        // 160,000 links are copied, but the body has only 801 link objects; a resource built once does not remember its links
        expect(lookups).to.be.at.most(2 * 801);
        expect(stringifyCalls).to.be.at.most(2 * 801 + 10);
    });

    it('builds one model per linkage meta of a resource when the cache keeps nothing', () => {
        class EmptyCache extends DeserializeCache {
            getCachedModel() { return null; }
        }
        const links = [1, 2, 3, 2, 3, 1].map((n) => ({ type: 'item', id: '1', meta: { n } }));
        const model = new Jsona({ DeserializeCache: EmptyCache }).deserialize({
            data: { type: 'cart', id: '1', relationships: { items: { data: links } } },
            included: [{ type: 'item', id: '1', attributes: { name: 'one' } }],
        }) as TJsonaModel;
        const [first, second, third, ...repeated] = model.items;
        expect(new Set([first, second, third]).size).to.equal(3);
        expect(repeated.map((item: TJsonaModel) => [first, second, third].indexOf(item))).to.deep.equal([1, 2, 0]);
        expect(third.resourceIdObjMeta).to.deep.equal({ n: 3 });
    });

    it('asks the cache once per link object for a resource built again and again, and remembers nothing for one built once', () => {
        let cacheLookups = 0;
        class CountingCache extends DeserializeCache {
            getCachedModel(...args: Parameters<DeserializeCache['getCachedModel']>) {
                cacheLookups += 1;
                return super.getCachedModel(...args);
            }
        }
        let remembered = 0;
        class CountingDeserializer extends JsonDeserializer {
            protected linkedModels = new (class extends WeakMap<object, TJsonaModel> {
                set(key: object, model: TJsonaModel) {
                    remembered += 1;
                    return super.set(key, model);
                }
            })();
        }
        const jsona = new Jsona({ DeserializeCache: CountingCache, JsonDeserializer: CountingDeserializer });
        // 200 users link one group with their own meta; the group lists all 200
        const users = Array.from({ length: 200 }, (_, n) => ({ type: 'user', id: n.toString(), attributes: { n }, relationships: { group: { data: { type: 'group', id: '1', meta: { n } } } } }));
        const group = { type: 'group', id: '1', attributes: { name: 'g' }, relationships: { members: { data: users.map(({ type, id }) => ({ type, id })) } } };
        const models = jsona.deserialize({ data: users, included: [group] }) as TJsonaModel[];
        expect(models[199].group.members[199].n).to.equal(199);
        // 40,200 links are resolved
        expect(cacheLookups).to.be.below(3 * 400);

        remembered = 0;
        // every user and the group are built once
        jsona.deserialize({
            data: users.map((user) => ({ ...user, relationships: { group: { data: { type: 'group', id: '1' } } } })),
            included: [{ type: 'group', id: '1', attributes: { name: 'g' } }],
        });
        expect(remembered).to.equal(0);
    });

    it('still creates a model per link and copy for resources nobody included, as 1.14.0', () => {
        const model = new Jsona().deserialize(createFanOut(3, 2)) as TJsonaModel;
        const copies = model.i.map((item: TJsonaModel) => item.t[0]);
        expect(copies).to.deep.equal([{ type: 't', id: '0' }, { type: 't', id: '0' }, { type: 't', id: '0' }]);
        expect(new Set(copies).size).to.equal(3);
    });

    it('rejects the 80 KB body of the review after a bounded number of models', () => {
        const body = createFanOut(1300, 1300);
        expect(JSON.stringify(body).length).to.be.below(82 * 1024);
        const mapper = new CountingJsonMapper();
        // 1.69 million models when accepted; the default allowance stops at a fifth of that
        expect(() => new Jsona({ jsonPropertiesMapper: mapper }).deserialize(body)).to.throw(Error, /repeated models exceed the work limit/);
        expect(mapper.createdModels).to.be.below(300000);
    });

    /** The allowance a deserializer computes for a body whose first models it has built. */
    class AllowanceProbe extends JsonDeserializer {
        protected repeatedModelsWork = Number.MAX_SAFE_INTEGER;
        getAllowance(body: object) {
            this.setJsonParsedObject(body);
            this.build();
            return this.getAllowedWork();
        }
    }
    const getAllowance = (body: object) => new AllowanceProbe(new JsonPropertiesMapper(), new DeserializeCache(), { repeatedModelsWorkLimit: Infinity }).getAllowance(body);
    /** 200 resources, each linked once: long values add characters, not work. */
    const createWideBody = (valueLength: number) => ({
        data: { type: 'l', id: '1', relationships: { r: { data: Array.from({ length: 200 }, (_, n) => ({ type: 'r', id: n.toString() })) } } },
        included: Array.from({ length: 200 }, (_, n) => ({ type: 'r', id: n.toString(), attributes: { text: 'x'.repeat(valueLength) } })),
    });

    it('gives a body with long values no more repeated work than the same body with short ones', () => {
        expect(getAllowance(createWideBody(5000))).to.equal(getAllowance(createWideBody(5)));
        expect(getAllowance(createFanOut(10, 10, `t${'x'.repeat(5000)}`))).to.equal(getAllowance(createFanOut(10, 10)));
    });

    it('gives a body with more first models more repeated work, but at most six units per character', () => {
        const floor = getAllowance(createFanOut(10, 10));
        expect(getAllowance(createFanOut(10, 200000))).to.be.above(floor);
        // 200,000 links of about 22 characters each, cheap to count
        expect(getAllowance(createFanOut(10, 200000))).to.be.at.most(6 * JSON.stringify(createFanOut(10, 200000)).length);
        // an array of zeros, 2 characters an item, buys nothing beyond the floor
        const filler = { type: 'p', id: '1', attributes: { a: new Array(200000).fill(0) } };
        const padded = createFanOut(10, 10);
        const body = { ...padded, data: [filler, padded.data] };
        expect(new AllowanceProbe(new SwitchCaseJsonMapper(), new DeserializeCache(), { repeatedModelsWorkLimit: Infinity }).getAllowance(body)).to.equal(floor);
    });
});

describe('the work limit charges what a repeated model really costs', () => {
    /** Counts the fields and relationships the mapper copies. */
    class CountingCopies extends JsonPropertiesMapper {
        copies = 0;
        setAttributes(model: TJsonaModel, attributes: Record<string, unknown>) {
            this.copies += Object.keys(attributes).length;
            super.setAttributes(model, attributes);
        }
        setRelationships(model: TJsonaModel, relationships: Record<string, never>) {
            this.copies += Object.keys(relationships).length;
            super.setRelationships(model, relationships);
        }
    }
    class CountingSwitchCaseCopies extends SwitchCaseJsonMapper {
        copies = 0;
        setAttributes(model: TJsonaModel, attributes: Record<string, unknown>) {
            this.copies += Object.keys(attributes).length;
            super.setAttributes(model, attributes);
        }
    }
    const createCountingMapper = (isSwitchCase: boolean) => (isSwitchCase ? new CountingSwitchCaseCopies() : new CountingCopies());
    /** `metas` links with their own meta lead to one resource; the first resource of `data` is filler, built once. */
    const createPadded = (metas: number, item: object, filler?: object) => ({
        data: [
            ...(filler ? [{ type: 'p', id: '1', ...filler }] : []),
            { type: 'l', id: '1', relationships: { i: { data: Array.from({ length: metas }, (_, n) => ({ type: 'i', id: '1', meta: { n } })) } } },
        ],
        included: [{ type: 'i', id: '1', ...item }],
    });
    const createFields = (count: number, prefix: string) => Object.fromEntries(Array.from({ length: count }, (_, j) => [`${prefix}${j.toString(36)}`, 0]));

    // the bodies of the review of round 4; each was accepted, or refused only after seconds
    const bodies = [
        ['switch case, 1400 × 1400 fields, 65 KB', true, createPadded(1400, { attributes: createFields(1400, 'f') }), 1500000],
        ['switch case, 1500 × 1500 fields, 20,000 zeros of filler', true, createPadded(1500, { attributes: createFields(1500, 'f') }, { attributes: { a: new Array(20000).fill(0) } }), 1500000],
        ['default, 1500 × 1500 fields, 6000 names of filler', false, createPadded(1500, { attributes: createFields(1500, 'f') }, { attributes: createFields(6000, '') }), 2100000],
        ['default, 1400 × 1400 relationships', false, createPadded(1400, { relationships: Object.fromEntries(Array.from({ length: 1400 }, (_, j) => [`r${j}`, { data: null }])) }), 800000],
    ] as const;
    for (const [label, isSwitchCase, body, maxCopies] of bodies) {
        it(`refuses ${label} after a bounded number of copies`, () => {
            const mapper = createCountingMapper(isSwitchCase);
            expect(() => new Jsona({ jsonPropertiesMapper: mapper }).deserialize(body as never)).to.throw(Error, /repeated models exceed the work limit/);
            expect(mapper.copies).to.be.below(maxCopies);
        });
    }
});

describe('validation before lookup', () => {
    const deserialize = (body: unknown) => new Jsona().deserialize(body as never);
    const root = { type: 'root', id: '1' };
    const linked = (data: unknown) => ({ ...root, relationships: { child: { data } } });
    for (const field of ['id', 'type']) {
        it(`never lets an invalid ${field} reach a model, nor coerces it in either index`, () => {
            const invalid = { ...root, [field]: { toString: 'private' }, attributes: { forged: true } };
            for (const body of [{ data: [linked(root), invalid] }, { data: linked(invalid) }, { data: linked({ ...root, id: '2' }), included: [{ ...linked(invalid), id: '2' }] }]) {
                expect(() => deserialize(body)).to.throw(Error, new RegExp(`^Jsona can not deserialize, "${field}"`));
            }
            // no linkage can reach these records
            expect(deserialize({ data: root, included: [invalid] })).to.deep.equal(root);
            expect(deserialize({ data: linked({ type: 'root', id: '2' }), included: [invalid] })).to.deep.equal({
                ...root, child: { type: 'root', id: '2' }, relationshipNames: ['child'],
            });
        });
    }
    for (const mapper of [new JsonPropertiesMapper(), new SwitchCaseJsonMapper()]) {
        const jsona = new Jsona({ jsonPropertiesMapper: mapper });
        it(`${mapper.constructor.name}: validates Redux root keys`, () => {
            for (const options of [{ entityType: { toString: false } }, { entityType: 'root', entityIds: { toString: false } }]) {
                expect(() => jsona.denormalizeReduxObject({ reduxObject: { root: {} }, ...options } as never)).to.throw(Error, /^Jsona can not denormalize/);
            }
        });
        for (const lazy of [false, true]) {
            it(`${mapper.constructor.name}: rejects invalid Redux identifiers before resolution or fallback (lazy=${lazy})`, () => {
                for (const target of [{}, { 1: { id: '1' } }]) {
                    for (const invalid of [{ type: 'child', id: ['1'] }, { type: ['child'], id: '1' }, { type: 'child', id: { $ne: null } }]) {
                        for (const data of [invalid, [invalid]]) {
                            const reduxObject = { root: { 1: linked(data) }, child: target };
                            expect(() => (jsona.denormalizeReduxObject({
                                reduxObject: reduxObject as never, entityType: 'root', entityIds: '1', returnBuilderInRelations: lazy,
                            }) as TJsonaModel).child).to.throw(Error, /^Jsona can not denormalize/);
                        }
                    }
                }
            });
        }
    }
});

describe('type + id keys never collide', () => {
    it('resolves linkages to item/11 and item1/1 to their own included resources', () => {
        const model = new Jsona().deserialize({
            data: {
                type: 'cart', id: '1',
                relationships: { first: { data: { type: 'item', id: '11' } }, second: { data: { type: 'item1', id: '1' } } },
            },
            included: [{ type: 'item', id: '11', attributes: { name: 'eleven' } }, { type: 'item1', id: '1', attributes: { name: 'one' } }],
        }) as TJsonaModel;

        expect(model.first.name).to.equal('eleven');
        expect(model.second.name).to.equal('one');
    });

    it('builds separate models for blog/posts-1 and blog-posts/1', () => {
        const models = new Jsona().deserialize({
            data: [{ type: 'blog', id: 'posts-1', attributes: { n: 1 } }, { type: 'blog-posts', id: '1', attributes: { n: 2 } }],
        }) as TJsonaModel[];

        expect(models).to.deep.equal([{ type: 'blog', id: 'posts-1', n: 1 }, { type: 'blog-posts', id: '1', n: 2 }]);
    });

    it('gives blog/posts-1 and blog-posts/1 distinct cache keys', () => {
        const cache = new DeserializeCache();
        const first: TJsonApiData = { type: 'blog', id: 'posts-1' };
        const second: TJsonApiData = { type: 'blog-posts', id: '1' };
        expect(cache.createCacheKey(first)).to.not.equal(cache.createCacheKey(second));
    });

    it('gives equal cache keys only for equal types, ids and metas of a resource and its linkage', () => {
        const cache = new DeserializeCache();
        // separators and digits of the keys themselves, where one part could pass for the end of another
        const texts = ['1', '11', '1:1', '|', '0|1', ',0|1', '1:1:1', '0,0|1:1'];
        const metas = [undefined, { n: 1 }, { n: 2 }];
        const identities = texts.flatMap((type) => texts.map((id) => ({ type, id })));
        const contentByKey = new Map<string, string>();
        const checkKey = (data: TJsonApiData, linkage?: TJsonApiData) => {
            const key = cache.createCacheKey(data, linkage as Parameters<DeserializeCache['createCacheKey']>[1]);
            const content = JSON.stringify([data.type, data.id, data.meta, linkage?.type, linkage?.id, linkage?.meta]);
            expect(contentByKey.get(key) ?? content).to.equal(content);
            contentByKey.set(key, content);
        };
        for (const identity of identities) {
            for (const meta of metas) {
                // with attributes the key is remembered, without them it is not
                for (const data of [{ ...identity, meta }, { ...identity, meta, attributes: {} }]) {
                    checkKey(data);
                    for (const linkageMeta of metas) {
                        for (const linkageIdentity of identities) checkKey(data, { ...linkageIdentity, meta: linkageMeta });
                    }
                }
            }
        }
        expect(contentByKey.size).to.equal(identities.length * metas.length * (1 + identities.length * metas.length));
    });

    it('gives distinct cache keys when the end of an id could pass for the start of the linkage', () => {
        const cache = new DeserializeCache();
        const first = cache.createCacheKey({ type: 'a', id: '1' }, { type: 't:ttttttttt', id: '9' });
        const second = cache.createCacheKey({ type: 'a', id: '11' }, { type: 't', id: 'ttttttttt:9' });
        expect(first).to.not.equal(second);
    });

    it('gives a number and the same digits as a string one key, and a resource object changed since a new one', () => {
        const cache = new DeserializeCache();
        const data: TJsonApiData = { type: 'item', id: 1, attributes: {} };
        const key = cache.createCacheKey(data, { type: 'item', id: 1 });
        expect(cache.createCacheKey(data, { type: 'item', id: '1' })).to.equal(key);
        expect(cache.createCacheKey({ ...data, id: '1' }, { type: 'item', id: '1' })).to.equal(key);

        data.id = 2;
        expect(cache.createCacheKey(data, { type: 'item', id: 2 })).to.equal(cache.createCacheKey({ ...data }, { type: 'item', id: 2 }));
        expect(cache.createCacheKey(data, { type: 'item', id: 2 })).to.not.equal(key);
        data.type = 'other';
        expect(cache.createCacheKey(data, { type: 'other', id: 2 })).to.not.equal(cache.createCacheKey(data, { type: 'item', id: 2 }));
    });

    it('gives an id object that changed in place a new key', () => {
        // an instance with its own toString, as database drivers give for an id
        class ObjectId {
            constructor(public value: string) {}
            toString() { return this.value; }
        }
        const cache = new DeserializeCache();
        const objectId = new ObjectId('1');
        const id = objectId as unknown as string;
        const data: TJsonApiData = { type: 'item', id, attributes: {} };
        const keyBefore = cache.createCacheKey(data, { type: 'item', id });
        objectId.value = '2';
        expect(cache.createCacheKey(data, { type: 'item', id })).to.not.equal(keyBefore);
    });

    it('serializes both item/11 and item1/1 into included', () => {
        const body = new Jsona().serialize({
            stuff: {
                type: 'cart', id: '1',
                first: { type: 'item', id: '11', name: 'eleven' },
                second: { type: 'item1', id: '1', name: 'one' },
                relationshipNames: ['first', 'second'],
            },
            includeNames: ['first', 'second'],
        });

        expect(body.included).to.deep.equal([
            { type: 'item', id: '11', attributes: { name: 'eleven' } },
            { type: 'item1', id: '1', attributes: { name: 'one' } },
        ]);
    });

    it('keeps an included model whose id looks like the number given to a repeated empty id', () => {
        const body = new Jsona().serialize({
            stuff: {
                type: 'cart', id: '1',
                drafts: [{ type: 'item', id: '', name: 'draft 1' }, { type: 'item', id: '', name: 'draft 2' }],
                other: { type: 'item', id: '0', name: 'real' },
                relationshipNames: ['drafts', 'other'],
            },
            includeNames: ['drafts', 'other'],
        });

        expect(body.included.map((item) => item.attributes.name)).to.deep.equal(['draft 1', 'draft 2', 'real']);
    });

    it('denormalizes blog/posts-1 and blog-posts/1 into their own models', () => {
        const model = new Jsona().denormalizeReduxObject({
            reduxObject: {
                feed: { 1: { id: '1', relationships: { a: { data: { type: 'blog', id: 'posts-1' } }, b: { data: { type: 'blog-posts', id: '1' } } } } },
                blog: { 'posts-1': { id: 'posts-1', attributes: { n: 1 } } },
                'blog-posts': { 1: { id: '1', attributes: { n: 2 } } },
            } as never,
            entityType: 'feed',
            entityIds: '1',
        }) as TJsonaModel;

        expect(model.a.n).to.equal(1);
        expect(model.b.n).to.equal(2);
    });
});

describe('invalid bodies are reported without logging models or parser excerpts', () => {
    let logged: unknown[][];
    const originalWarn = console.warn;
    const originalError = console.error;

    beforeEach(() => {
        logged = [];
        console.warn = (...args: unknown[]) => { logged.push(args); };
        console.error = (...args: unknown[]) => { logged.push(args); };
    });

    afterEach(() => {
        console.warn = originalWarn;
        console.error = originalError;
    });

    it('tells metas that can not be serialized apart by identity, without logging the failure', () => {
        for (const createMeta of [() => ({ toJSON() { throw new Error('private'); } }), () => ({ toJSON: () => undefined }), () => ({ n: BigInt(5) })]) {
            const [shared, other] = [createMeta(), createMeta()];
            const items = [shared, shared, other].map((meta) => ({ type: 'item', id: '1', meta }));
            const model = new Jsona().deserialize({
                data: { type: 'list', id: '1', meta: createMeta(), relationships: { items: { data: items } } },
                included: [{ type: 'item', id: '1', attributes: { name: 'a' } }],
            } as never) as TJsonaModel;
            expect(model.items[0]).to.equal(model.items[1]);
            expect(model.items[0]).to.not.equal(model.items[2]);
            expect(model.items.map((item: TJsonaModel) => item.resourceIdObjMeta)).to.deep.equal([shared, shared, other]);
        }
        expect(logged).to.deep.equal([]);
    });

    it('returns undefined for a body that is not valid JSON, with a warning that does not echo it', () => {
        expect(new Jsona().deserialize('{"password":hunter2-secret}')).to.equal(undefined);
        expect(logged).to.have.length(1);
        expect(logged.flat().map(String).join()).to.match(/^Jsona: deserialize /).and.not.include('hunter2');
    });

    for (const body of ['null', '5', '"private"', '[]', '[{"type":"private","id":"1"}]']) {
        it(`returns undefined with a warning for the body ${body}, which is not a JSON:API document`, () => {
            expect(new Jsona().deserialize(body)).to.equal(undefined);
            expect(logged).to.have.length(1);
            expect(logged.flat().map(String).join()).to.match(/^Jsona: deserialize /).and.not.include('private');
        });
    }

    it('still returns undefined for an empty document and for null data', () => {
        expect(new Jsona().deserialize('{"data":null}')).to.equal(undefined);
        expect(new Jsona().deserialize({})).to.equal(undefined);
    });

    const secret = 'card-4111-secret';
    const checkLogsHaveNoSecret = () => {
        expect(JSON.stringify(logged.map((args) => args.map(String)))).to.not.include(secret);
        expect(logged.flat().some((arg) => typeof arg === 'object' && arg !== null)).to.equal(false);
    };

    it('does not log the model when it has no type', () => {
        expect(() => new Jsona().serialize({ stuff: { id: '1', card: secret } })).to.throw(Error);
        checkLogsHaveNoSecret();
    });

    it('does not log a related model that has no type', () => {
        const stuff = { type: 'order', id: '1', buyer: { id: '2', card: secret }, items: [{ id: '3', card: secret }], relationshipNames: ['buyer', 'items'] };
        new Jsona().serialize({ stuff });
        expect(logged.length).to.equal(2);
        expect(() => new Jsona().serialize({ stuff, includeNames: ['buyer'] })).to.throw(Error, /type of a related model is not set or incorrect$/);
        checkLogsHaveNoSecret();
    });

    it('does not log the value of a broken relationshipNames', () => {
        new Jsona().serialize({ stuff: { type: 'order', id: '1', relationshipNames: secret } });
        expect(logged.length).to.be.above(0);
        checkLogsHaveNoSecret();
    });
});
