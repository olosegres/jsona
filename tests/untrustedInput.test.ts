/**
 * Bodies a server deserializes from its clients are untrusted: these tests hold the deserializer to work proportional to the body,
 * to the JSON:API rules for `type` and `id`, to unambiguous `type` + `id` keys, and to errors and logs that carry no input data.
 * Prototype keys (`__proto__`, `constructor`) are covered in prototypePollution.test.ts.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import { expect } from 'chai';
import Jsona, { JsonPropertiesMapper, SwitchCaseJsonMapper } from '../src';
import { DeserializeCache } from '../src/cache';
import type { TJsonaModel, TJsonApiData } from '../src/JsonaTypes';

const deserializeErrorPattern = /^Jsona can not deserialize/;

/** The default mapper, counting the models it creates: a structural measure of the work, steady under any machine load. */
class CountingJsonMapper extends JsonPropertiesMapper {
    createdModels = 0;

    createModel(type: string): TJsonaModel {
        this.createdModels += 1;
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

        it(`deserializes a 30-level doubling body ${label} (a few KB) at once`, () => {
            const body = JSON.stringify(createDoublingChain(30, id));
            expect(body.length).to.be.below(6000);
            const startedAt = Date.now();
            new Jsona().deserialize(body);
            expect(Date.now() - startedAt).to.be.below(1000);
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
                relationships: { items: { data: Array.from({ length: 1000 }, (_, i) => ({ type: 'item', id: '1', meta: { n: i } })) } },
            },
            included: [{ type: 'item', id: '1', attributes }],
        };

        expect(() => new Jsona({ jsonPropertiesMapper: mapper }).deserialize(body)).to.throw(Error, deserializeErrorPattern);
        expect(mapper.createdModels).to.be.below(1000);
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

    it('serializes the meta of a resource once, however many linkages reach it', () => {
        const meta = { note: 'x'.repeat(50000) };
        const body = {
            data: { type: 'list', id: '1', relationships: { items: { data: Array.from({ length: 2000 }, () => ({ type: 'item', id: '1' })) } } },
            included: [{ type: 'item', id: '1', meta, attributes: { name: 'first' } }],
        };
        const originalStringify = JSON.stringify;
        let stringifiedLength = 0;
        JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
            const result = originalStringify(...args);
            stringifiedLength += result?.length ?? 0;
            return result;
        }) as typeof JSON.stringify;

        try {
            new Jsona().deserialize(body);
        } finally {
            JSON.stringify = originalStringify;
        }

        expect(stringifiedLength).to.be.below(4 * originalStringify(meta).length);
    });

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

            it('keeps the resource id and type when attributes carry id and type', () => {
                const model = deserialize({ data: { type: 'comment', id: '5', attributes: { type: 'admin', id: '999', text: 'hi' } } });
                expect(model).to.deep.equal({ type: 'comment', id: '5', text: 'hi' });
            });

            it('ignores relationships named id and type', () => {
                const model = deserialize({
                    data: {
                        type: 'comment', id: '5',
                        relationships: { id: { data: { type: 'comment', id: '999' } }, type: { data: { type: 'role', id: '1' } } },
                    },
                });
                expect(model.id).to.equal('5');
                expect(model.type).to.equal('comment');
                expect(model.relationshipNames ?? []).to.deep.equal([]);
            });

            it('drops an attribute that would replace the list of relationship names', () => {
                const name = mapperName === 'SwitchCaseJsonMapper' ? 'relationship-names' : 'relationshipNames';
                const model = deserialize({
                    data: {
                        type: 'person', id: '1', attributes: { [name]: ['email'], email: 'a@example.com' },
                        relationships: { team: { data: { type: 'team', id: '2' } } },
                    },
                });
                expect(model.relationshipNames).to.deep.equal(['team']);
                expect(model.email).to.equal('a@example.com');
            });

            it('keeps the list of relationship names when a relationship would replace it', () => {
                const name = mapperName === 'SwitchCaseJsonMapper' ? 'relationship-names' : 'relationshipNames';
                const model = deserialize({
                    data: {
                        type: 'person', id: '1',
                        relationships: { [name]: { data: { type: 'tag', id: '3' } }, team: { data: { type: 'team', id: '2' } } },
                    },
                });
                // the default mapper drops that relationship; the switch-case one keeps it under its kebab-case name
                const expectedNames = mapperName === 'SwitchCaseJsonMapper' ? ['relationship-names', 'team'] : ['team'];
                expect(model.relationshipNames).to.deep.equal(expectedNames);
            });

            for (const [label, id] of [['an object', { $ne: null }], ['an array', ['1']], ['a boolean', true]] as const) {
                it(`rejects ${label} as a resource id`, () => {
                    expect(() => deserialize({ data: { type: 'comment', id } })).to.throw(Error, deserializeErrorPattern);
                });

                it(`rejects ${label} as a linkage id`, () => {
                    const body = { data: { type: 'comment', id: '1', relationships: { author: { data: { type: 'person', id } } } } };
                    expect(() => deserialize(body)).to.throw(Error, deserializeErrorPattern);
                });

                it(`rejects ${label} as the id of an included resource`, () => {
                    const body = {
                        data: { type: 'comment', id: '1', relationships: { author: { data: { type: 'person', id: '2' } } } },
                        included: [{ type: 'person', id: '2', attributes: { name: 'A' }, relationships: { team: { data: { type: 'team', id } } } }],
                    };
                    expect(() => deserialize(body)).to.throw(Error, deserializeErrorPattern);
                });
            }

            for (const [label, type] of [['a number', 42], ['an empty string', ''], ['an object', { a: 1 }], ['missing', undefined]] as const) {
                it(`rejects a resource type that is ${label} with a clear error`, () => {
                    expect(() => deserialize({ data: { type, id: '1' } })).to.throw(Error, deserializeErrorPattern);
                });

                it(`rejects a linkage type that is ${label} with a clear error`, () => {
                    const body = { data: { type: 'comment', id: '1', relationships: { author: { data: { type, id: '2' } } } } };
                    expect(() => deserialize(body)).to.throw(Error, deserializeErrorPattern);
                });
            }

            it('rejects a linkage that is not an object', () => {
                const body = { data: { type: 'comment', id: '1', relationships: { tags: { data: ['x'] } } } };
                expect(() => deserialize(body)).to.throw(Error, deserializeErrorPattern);
            });

            it('accepts numeric ids, a resource without id and a null id as before', () => {
                expect(deserialize({ data: { type: 'comment', id: 7 } })).to.deep.equal({ type: 'comment', id: 7 });
                expect(deserialize({ data: { type: 'comment', attributes: { text: 'new' } } })).to.deep.equal({ type: 'comment', id: undefined, text: 'new' });
                expect(deserialize({ data: { type: 'comment', id: null } })).to.deep.equal({ type: 'comment', id: null });
            });
        });
    }

    describe('denormalizeReduxObject', () => {
        it('keeps the entity id and type when attributes carry id and type, and ignores relationships named id', () => {
            const model = new Jsona().denormalizeReduxObject({
                reduxObject: {
                    comment: { 5: { id: '5', attributes: { id: '999', type: 'admin', text: 'hi' }, relationships: { id: { data: { type: 'comment', id: '5' } } } } },
                } as never,
                entityType: 'comment',
                entityIds: '5',
            }) as TJsonaModel;

            expect(model).to.deep.equal({ type: 'comment', id: '5', text: 'hi' });
        });

        it('rejects an entity whose id is an object', () => {
            const reduxObject = { comment: { 5: { id: { $ne: null } } } } as never;
            expect(() => new Jsona().denormalizeReduxObject({ reduxObject, entityType: 'comment', entityIds: '5' })).to.throw(Error, /^Jsona can not denormalize/);
        });
    });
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

describe('invalid bodies fail loudly, and logs carry no input data', () => {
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

    it('throws on a body that is not valid JSON, without echoing the body or logging it', () => {
        let thrown: unknown;
        try {
            new Jsona().deserialize('{"password":hunter2-secret}');
        } catch (e) {
            thrown = e;
        }

        expect(thrown).to.be.instanceOf(Error);
        expect((thrown as Error).message).to.match(deserializeErrorPattern);
        expect((thrown as Error).message).to.not.include('hunter2');
        expect(logged).to.deep.equal([]);
    });

    for (const body of ['null', '5', '"text"', '[]', '[{"type":"a","id":"1"}]']) {
        it(`throws a clear error on the body ${body}, which is not a JSON:API document`, () => {
            expect(() => new Jsona().deserialize(body)).to.throw(Error, deserializeErrorPattern);
        });
    }

    it('throws a clear error when an array is passed as the parsed body', () => {
        expect(() => new Jsona().deserialize([] as never)).to.throw(Error, deserializeErrorPattern);
    });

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
        new Jsona().serialize({
            stuff: { type: 'order', id: '1', buyer: { id: '2', card: secret }, items: [{ id: '3', card: secret }], relationshipNames: ['buyer', 'items'] },
            includeNames: ['buyer'],
        });
        expect(logged.length).to.be.above(0);
        checkLogsHaveNoSecret();
    });

    it('does not log the value of a broken relationshipNames', () => {
        new Jsona().serialize({ stuff: { type: 'order', id: '1', relationshipNames: secret } });
        expect(logged.length).to.be.above(0);
        checkLogsHaveNoSecret();
    });
});
