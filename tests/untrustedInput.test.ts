/**
 * Bodies a server deserializes from its clients are untrusted: these tests hold the deserializer to work proportional to the body,
 * to the JSON:API rules for `type` and `id`, to unambiguous `type` + `id` keys, and to errors and logs that carry no input data.
 * Prototype keys (`__proto__`, `constructor`) are covered in prototypePollution.test.ts.
 */
import { describe, it } from 'node:test';
import { expect } from 'chai';
import Jsona, { JsonPropertiesMapper } from '../src';
import type { TJsonaModel } from '../src/JsonaTypes';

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

    it('skips empty entries of data and included instead of failing on them', () => {
        const model = new Jsona().deserialize({
            data: [null, { type: 'article', id: '1', relationships: { author: { data: { type: 'person', id: '2' } } } }],
            included: [null, { type: 'person', id: '2', attributes: { name: 'first author' } }],
        } as never) as TJsonaModel[];

        expect(model[0].author).to.deep.equal({ type: 'person', id: '2', name: 'first author' });
    });
});
