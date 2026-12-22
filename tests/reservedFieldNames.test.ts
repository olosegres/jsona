/**
 * Attributes and relationships named `type` or `id`, which JSON:API reserves but real APIs send. The model gets them, as in 1.14.0
 * (1.14.4 dropped them by mistake), and the first one that replaces a model's own type or id prints one warning. Identity used
 * inside the library (cache, linkage and `included` lookups, circular links, Redux lookups) comes from the body's resource type and
 * id only, so such a field never makes one resource stand in for another.
 *
 * The warning is shown once and node:test runs each file in its own process, so the warning tests come first and in this order.
 */
import { execFile } from 'node:child_process';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { promisify } from 'node:util';
import { expect } from 'chai';
import Jsona, { JsonPropertiesMapper, SwitchCaseJsonMapper } from '../src';
import type { TJsonaModel, TJsonApiBody, TReduxObject } from '../src/JsonaTypes';

/** The body of the GitHub issue that reported the loss: an API whose resources carry an attribute named `type`. */
const typeAttributeBody: TJsonApiBody = {
    data: [
        { id: '1', type: 'box', attributes: { type: 'line', name: 'a' } },
        { id: '2', type: 'box', attributes: { type: 'whatbox', name: 'b' }, relationships: { note: { data: { type: 'note', id: '9' } } } },
    ],
    included: [{ id: '9', type: 'note', attributes: { type: 'json', text: 'x' } }],
};

/** The same resources as json-api-normalizer stores them. */
const typeAttributeReduxObject: TReduxObject = {
    box: {
        1: { id: '1', attributes: { type: 'line', name: 'a' } },
        2: { id: '2', attributes: { type: 'whatbox', name: 'b' }, relationships: { note: { data: { type: 'note', id: '9' } } } },
    },
    note: { 9: { id: '9', attributes: { type: 'json', text: 'x' } } },
};

const getTypesAndNames = (models: TJsonaModel[]) => models.map((model) => [model.type, model.name]);

const mappers = [['JsonPropertiesMapper', () => new JsonPropertiesMapper()], ['SwitchCaseJsonMapper', () => new SwitchCaseJsonMapper()]] as const;

/** Keeps the resource's own type and moves the attribute, as the README suggests. */
class KindMapper extends JsonPropertiesMapper {
    setAttributes(model: TJsonaModel, { type, ...attributes }: { type?: string }) {
        super.setAttributes(model, { ...attributes, kind: type });
    }
}

describe('a reserved name that replaces the type or id of a model: one warning', () => {
    let warn: ReturnType<typeof mock.method>;

    beforeEach(() => {
        warn = mock.method(console, 'warn', () => {});
    });

    afterEach(() => {
        warn.mock.restore();
    });

    it('does not warn without reserved names, nor when they repeat the resource\'s own type and id, or when the mapper moves them', () => {
        const jsona = new Jsona();
        jsona.deserialize({ data: { type: 'box', id: '1', attributes: { name: 'a' }, relationships: { note: { data: null } } } });
        jsona.deserialize({ data: { type: 'box', id: '1', attributes: { type: 'box', id: '1' } } });
        new Jsona({ jsonPropertiesMapper: new KindMapper() }).deserialize(typeAttributeBody);
        // links alone replace nothing on the model
        jsona.deserialize({ data: { type: 'box', id: '1', relationships: { type: { links: { related: '/type' } } } } });
        jsona.denormalizeReduxObject({ reduxObject: { box: { 1: { id: '1', attributes: { id: '1' } } } }, entityType: 'box' });
        expect(warn.mock.callCount()).to.equal(0);
    });

    it('warns once, names the spec and the planned change, and quotes nothing from the body', () => {
        new Jsona().deserialize(typeAttributeBody);

        expect(warn.mock.callCount()).to.equal(1);
        const message = warn.mock.calls[0].arguments.join(' ');
        expect(message).to.match(/^Jsona: .*JSON:API.*2\.0/);
        expect(message).to.not.match(/line|whatbox|\bbox\b|\bnote\b/);
    });

    it('stays silent for every later body, relationship and Redux entity', () => {
        new Jsona().deserialize(typeAttributeBody);
        new Jsona().deserialize({ data: { type: 'box', id: '1', relationships: { id: { data: { type: 'box', id: '2' } } } } });
        new Jsona().denormalizeReduxObject({ reduxObject: typeAttributeReduxObject, entityType: 'box' });
        expect(warn.mock.callCount()).to.equal(0);
    });
});

describe('each way to replace the type or id of a model warns by itself', { concurrency: true }, () => {
    const link = { data: { type: 'kind', id: '3' } };
    const triggers = [
        ['deserialize, an attribute', 'deserialize', { data: { type: 'box', id: '1', attributes: { id: '2' } } }],
        ['deserialize, a relationship', 'deserialize', { data: { type: 'box', id: '1', relationships: { type: link } } }],
        ['Redux, an attribute', 'denormalizeReduxObject', { entityType: 'box', reduxObject: { box: { 1: { id: '1', attributes: { type: 'line' } } } } }],
        ['Redux, a relationship', 'denormalizeReduxObject', { entityType: 'box', returnBuilderInRelations: true, reduxObject: { box: { 1: { id: '1', relationships: { id: link } } } } }],
    ] as const;

    /** Runs in a process of its own, as the warning is shown once per process. */
    const runScript = (script: string) => promisify(execFile)(process.execPath, [
        '--import', 'tsx', '--input-type=module', '-e', `import { Jsona } from './src/index.ts'; const jsona = new Jsona(); ${script}`,
    ]);

    for (const [label, method, input] of triggers) {
        it(label, async () => {
            const call = `jsona.${method}(${JSON.stringify(input)});`;
            const { stderr } = await runScript(call + call);
            expect(stderr.match(/^Jsona: /gm)).to.have.length(1);
        });
    }

    it('without building a lazy relationship to find out', async () => {
        const [, method, input] = triggers[3];
        const { stdout } = await runScript(
            `const [box] = jsona.${method}(${JSON.stringify(input)}); console.log(typeof Object.getOwnPropertyDescriptor(box, 'id').get);`,
        );
        expect(stdout.trim()).to.equal('function');
    });
});

describe('fields named type and id reach the model, as in 1.14.0', () => {
    for (const [mapperName, createMapper] of mappers) {
        describe(mapperName, () => {
            const jsona = new Jsona({ jsonPropertiesMapper: createMapper() });

            it('deserialize: attributes, in primary and included resources', () => {
                const models = jsona.deserialize(typeAttributeBody) as TJsonaModel[];
                expect(getTypesAndNames(models)).to.deep.equal([['line', 'a'], ['whatbox', 'b']]);
                expect(models[1].note).to.deep.equal({ type: 'json', id: '9', text: 'x' });

                const model = jsona.deserialize({ data: { type: 'comment', id: '5', attributes: { id: 'c-5', text: 'hi' } } });
                expect(model).to.deep.equal({ type: 'comment', id: 'c-5', text: 'hi' });
            });

            it('deserialize: a relationship becomes a related model and wins over an attribute of the same name', () => {
                const model = jsona.deserialize({
                    data: {
                        type: 'box', id: '1', attributes: { type: 'line' },
                        relationships: { type: { data: { type: 'kind', id: '3' } }, id: { data: null } },
                    },
                    included: [{ type: 'kind', id: '3', attributes: { label: 'x' } }],
                });
                expect(model).to.deep.equal({ type: { type: 'kind', id: '3', label: 'x' }, id: null, relationshipNames: ['type', 'id'] });
            });

            for (const returnBuilderInRelations of [false, true]) {
                it(`denormalizeReduxObject: attributes and relationships (lazy=${returnBuilderInRelations})`, () => {
                    const models = jsona.denormalizeReduxObject({ reduxObject: typeAttributeReduxObject, entityType: 'box', returnBuilderInRelations }) as TJsonaModel[];
                    expect(getTypesAndNames(models)).to.deep.equal([['line', 'a'], ['whatbox', 'b']]);
                    expect(models[1].note).to.deep.equal({ type: 'json', id: '9', text: 'x' });

                    const box = jsona.denormalizeReduxObject({
                        reduxObject: {
                            box: { 1: { id: '1', relationships: { type: { data: { type: 'kind', id: '3' } } } } },
                            kind: { 3: { id: '3', attributes: { label: 'x' } } },
                        },
                        entityType: 'box', entityIds: '1', returnBuilderInRelations,
                    }) as TJsonaModel;
                    expect(box.type).to.deep.equal({ type: 'kind', id: '3', label: 'x' });
                    expect(box.relationshipNames).to.deep.equal(['type']);
                });
            }
        });
    }

    it('hands the values to a custom properties mapper', () => {
        const models = new Jsona({ jsonPropertiesMapper: new KindMapper() }).deserialize(typeAttributeBody) as TJsonaModel[];
        expect(models[0]).to.deep.equal({ type: 'box', id: '1', name: 'a', kind: 'line' });
    });

    it('hands the links and meta of such a relationship to the mapper', () => {
        const calls: unknown[] = [];
        class RecordingMapper extends JsonPropertiesMapper {
            setRelationshipLinks = (_model: TJsonaModel, name: string, links: object) => { calls.push([name, links]); };
            setRelationshipMeta = (_model: TJsonaModel, name: string, meta: object) => { calls.push([name, meta]); };
        }
        new Jsona({ jsonPropertiesMapper: new RecordingMapper() }).deserialize({
            data: { type: 'box', id: '1', relationships: { type: { links: { related: '/type' }, meta: { n: 1 } } } },
        });
        expect(calls).to.deep.equal([['type', { related: '/type' }], ['type', { n: 1 }]]);
    });

    it('still ignores a value under relationships that is no relationship', () => {
        const model = new Jsona().deserialize({ data: { type: 'box', id: '1', relationships: { type: 'line', id: 7 } } } as never);
        expect(model).to.deep.equal({ type: 'box', id: '1' });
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
