/**
 * Inputs for baselineCompatibility.test.ts: what applications really feed Jsona, valid or not. Each case gets one build of the
 * library and creates its input itself, so no build sees an input another one changed. A new bug report adds its input here.
 */
import type { TJsonaModel } from '../src/JsonaTypes';
import type * as Baseline from 'jsona-baseline';

/** The exports both the baseline and the current build have. */
export type TLibrary = typeof Baseline;
type TRun = (library: TLibrary) => unknown;

export const corpus = new Map<string, TRun>();

const add = (name: string, run: TRun) => {
    if (corpus.has(name)) throw new Error(`Two corpus cases are named "${name}"`);
    corpus.set(name, run);
};

/** A case per built-in JSON mapper: the switch-case one adds " (switch case)" to the name. */
const addBody = (name: string, createBody: () => unknown, options?: { preferNestedDataFromData?: boolean }) => {
    add(name, ({ Jsona }) => new Jsona().deserialize(createBody() as never, options));
    add(`${name} (switch case)`, ({ Jsona, SwitchCaseJsonMapper }) =>
        new Jsona({ jsonPropertiesMapper: new SwitchCaseJsonMapper() }).deserialize(createBody() as never, options));
};

const addStuff = (name: string, createStuff: () => TJsonaModel | TJsonaModel[], includeNames?: string[]) => {
    add(name, ({ Jsona }) => new Jsona().serialize({ stuff: createStuff(), includeNames }));
    add(`${name} (switch case)`, ({ Jsona, SwitchCaseModelMapper }) =>
        new Jsona({ modelPropertiesMapper: new SwitchCaseModelMapper() }).serialize({ stuff: createStuff(), includeNames }));
};

const addRedux = (name: string, createReduxObject: () => unknown, options: object = {}) => {
    for (const returnBuilderInRelations of [false, true]) {
        add(`${name}${returnBuilderInRelations ? ' (lazy)' : ''}`, ({ Jsona }) => {
            const models = new Jsona().denormalizeReduxObject({
                reduxObject: createReduxObject() as never, entityType: 'post', returnBuilderInRelations, ...options,
            });
            // a lazy relation is resolved, and may fail, only when it is read
            for (const model of [models].flat()) {
                for (const key of Object.keys(model ?? {})) void model[key];
                for (const key of Object.keys(model?.nonStandardRelationships ?? {})) void model.nonStandardRelationships[key];
            }
            return models;
        });
    }
};

const post = (members: object = {}) => ({ type: 'post', id: '1', attributes: { title: 'a' }, ...members });
const user = (members: object = {}) => ({ type: 'user', id: '2', attributes: { name: 'b' }, ...members });

/** Values a loosely written backend puts where JSON:API wants an object. */
const looseValues: Array<[string, () => unknown]> = [
    ['null', () => null], ['[]', () => []], ['{}', () => ({})], ['false', () => false], ['true', () => true], ['0', () => 0], ['5', () => 5],
    ['""', () => ''], ['"abc"', () => 'abc'], ['[1]', () => [1]], ['["abc"]', () => ['abc']], ['[null]', () => [null]], ['[false]', () => [false]],
];

// --- ordinary valid bodies ---

addBody('a collection with included, nested links, meta and links', () => ({
    data: [
        post({
            meta: { 'view-count': 5 }, links: { self: '/posts/1' },
            relationships: {
                author: { data: { type: 'user', id: '2' }, links: { related: '/users/2' }, meta: { role: 'owner' } },
                'co-authors': { data: [{ type: 'user', id: '2', meta: { order: 1 } }, { type: 'user', id: '3', meta: { order: 2 } }] },
                tags: { data: [] }, cover: { data: null }, comments: { links: { related: '/posts/1/comments' } },
            },
        }),
        { type: 'post', id: '2', attributes: { 'long-title': { 'inner-key': ['x', { 'deep-key': 1 }] } }, relationships: { author: { data: { type: 'user', id: '9' } } } },
    ],
    included: [user({ relationships: { posts: { data: [{ type: 'post', id: '1' }, { type: 'post', id: '2' }] } } }), user({ id: '3' })],
    meta: { total: 2 }, links: { next: null }, jsonapi: { version: '1.0' },
}));
addBody('a JSON string', () => JSON.stringify({ data: post({ relationships: { author: { data: { type: 'user', id: '2' } } } }), included: [user()] }));
addBody('an empty collection', () => ({ data: [] }));
addBody('attributes holding a nested constructor field or an object without prototype', () => ({
    data: post({ attributes: { 'a-b': { constructor: 'x', 'c-d': 1 }, 'e-f': Object.assign(Object.create(null), { 'c-d': 1 }) } }),
}));
addBody('null data', () => ({ data: null }));
addBody('an error document', () => ({ errors: [{ title: 'x' }] }));
addBody('an empty document', () => ({}));
addBody('a resource without id', () => ({ data: { type: 'post', attributes: { title: 'new' } } }));
addBody('numeric ids', () => ({ data: post({ id: 1, relationships: { author: { data: { type: 'user', id: '2' } } } }), included: [user({ id: 2 })] }));
addBody('a circular pair', () => ({
    data: post({ relationships: { author: { data: { type: 'user', id: '2' } } } }),
    included: [user({ relationships: { favourite: { data: { type: 'post', id: '1' } } } })],
}));
addBody('a resource linking itself', () => ({ data: post({ relationships: { self: { data: { type: 'post', id: '1' } } } }) }));
for (const preferNestedDataFromData of [false, true]) {
    addBody(`a resource both in data and included, preferNestedDataFromData ${preferNestedDataFromData}`, () => ({
        data: [post({ relationships: { author: { data: { type: 'user', id: '2' } } } }), user({ attributes: { name: 'from data' } })],
        included: [user()],
    }), { preferNestedDataFromData });
}
addBody('the same resource twice in data', () => ({ data: [post(), post({ attributes: { title: 'second' } })] }));
addBody('the same resource twice in included', () => ({
    data: post({ relationships: { author: { data: { type: 'user', id: '2' } } } }), included: [user(), user({ attributes: { name: 'second' } })],
}));
addBody('names of Object.prototype members', () => ({
    data: { type: 'constructor', id: 'toString', attributes: { constructor: 'a', toString: 'b' }, relationships: { valueOf: { data: { type: 'toString', id: '1' } } } },
}));

// --- loose bodies ---

for (const [label, create] of looseValues) {
    addBody(`body ${label}`, create);
    addBody(`body as the string '${JSON.stringify(create())}'`, () => JSON.stringify(create()));
    addBody(`data ${label}`, () => ({ data: create() }));
    addBody(`included ${label}`, () => ({ data: post({ relationships: { author: { data: { type: 'user', id: '2' } } } }), included: create() }));
    for (const member of ['attributes', 'relationships', 'meta', 'links']) {
        addBody(`${member} ${label}`, () => ({ data: { ...post(), [member]: create() } }));
        addBody(`${member} ${label} of an included resource`, () => ({
            data: post({ relationships: { author: { data: { type: 'user', id: '2' } } } }), included: [user({ [member]: create() })],
        }));
        addBody(`${member} ${label} of an included resource nothing links to`, () => ({ data: post(), included: [user({ [member]: create() })] }));
    }
    addBody(`a relationship ${label}`, () => ({ data: post({ relationships: { author: create() } }) }));
    addBody(`linkage ${label}`, () => ({ data: post({ relationships: { author: { data: create() } } }) }));
    addBody(`linkage meta ${label}`, () => ({
        data: post({ relationships: { author: { data: { type: 'user', id: '2', meta: create() } } } }), included: [user()],
    }));
}
addBody('included keyed by position, as PHP sends a filtered array', () => ({
    data: post({ relationships: { author: { data: { type: 'user', id: '2' } } } }), included: { 1: user() },
}));
addBody('not JSON', () => '<html>502 Bad Gateway</html>');
addBody('an array of resources instead of a document', () => [post()]);

const looseIdentities: Array<[string, () => unknown]> = [
    ['absent', () => undefined], ['null', () => null], ['""', () => ''], ['0', () => 0], ['5', () => 5], ['true', () => true], ['false', () => false],
    ['5n', () => BigInt(5)], ['{}', () => ({})], ['{"$ne":null}', () => ({ $ne: null })], ['[]', () => []], ['["1"]', () => ['1']],
];
for (const member of ['type', 'id']) {
    for (const [label, create] of looseIdentities) {
        addBody(`${member} ${label}`, () => ({ data: { ...post(), [member]: create() } }));
        addBody(`linkage ${member} ${label}, included the same`, () => ({
            data: post({ relationships: { author: { data: { type: 'user', id: '2', [member]: create() } } } }), included: [user({ [member]: create() })],
        }));
        addBody(`linkage ${member} ${label}, not included`, () => ({
            data: post({ relationships: { author: { data: { type: 'user', id: '2', [member]: create() } } } }), included: [user()],
        }));
        addBody(`${member} ${label} of an included resource nothing links to`, () => ({ data: post(), included: [user({ [member]: create() })] }));
        addRedux(`Redux linkage ${member} ${label}`, () => ({
            post: { 1: { id: '1', relationships: { author: { data: { type: 'user', id: '2', [member]: create() } } } } }, user: { 2: { id: '2' } },
        }));
        addRedux(`Redux linkage list with ${member} ${label}`, () => ({
            post: { 1: { id: '1', relationships: { author: { data: [{ type: 'user', id: '2', [member]: create() }] } } } }, user: { 2: { id: '2' } },
        }));
    }
}
addBody('linkage id null, included without id', () => ({ data: post({ relationships: { author: { data: { type: 'user', id: null } } } }), included: [user({ id: undefined })] }));
addBody('linkage id null, included id "null"', () => ({ data: post({ relationships: { author: { data: { type: 'user', id: null } } } }), included: [user({ id: 'null' })] }));

/** What a database driver uses for ids: an instance, never the result of JSON.parse. */
class ObjectIdLike {
    constructor(private hex: string) {}
    toString() { return this.hex; }
}
const objectId = new ObjectIdLike('abc');
addBody('an ObjectId-like instance as id', () => ({
    data: post({ id: objectId, relationships: { author: { data: { type: 'user', id: objectId } } } }), included: [user({ id: objectId })],
}));
addBody('BigInt in meta and linkage meta', () => ({
    data: post({ meta: { n: BigInt(5) }, relationships: { author: { data: { type: 'user', id: '2', meta: { n: BigInt(5) } } } } }), included: [user()],
}));
addBody('meta that fails to serialize', () => ({ data: post({ meta: { toJSON: failToSerialize } }) }));
function failToSerialize() { throw new Error('private'); }

// --- fields with names Jsona itself uses (#74) ---

addBody('attributes named type and id', () => ({
    data: [post({ attributes: { type: 'line', id: 'own' } }), post({ id: '2', relationships: { note: { data: { type: 'note', id: '9' } } } })],
    included: [{ type: 'note', id: '9', attributes: { type: 'json', text: 'x' } }],
}));
addBody('relationships named type and id', () => ({
    data: post({ attributes: { type: 'line' }, relationships: { type: { data: { type: 'user', id: '2' } }, id: { data: null } } }), included: [user()],
}));
addBody('non-relationships named type and id', () => ({ data: post({ relationships: { type: 'line', id: 7 } }) }));
addBody('an attribute named relationshipNames', () => ({ data: post({ attributes: { relationshipNames: ['parent', 'child'], n: 1 } }) }));
addBody('an attribute named relationship-names', () => ({ data: post({ attributes: { 'relationship-names': ['parent', 'child'], n: 1 } }) }));
addBody('a relationship named relationshipNames', () => ({ data: post({ relationships: { relationshipNames: { data: null } } }) }));
addBody('an attribute and a relationship of one name', () => ({
    data: post({ attributes: { author: 'text' }, relationships: { author: { data: { type: 'user', id: '2' } } } }), included: [user()],
}));
addBody('attributes named meta, links and resourceIdObjMeta', () => ({
    data: post({
        attributes: { meta: 'attribute', links: 'attribute' }, meta: { m: 1 }, links: { self: '/posts/1' },
        relationships: { author: { data: { type: 'user', id: '2', meta: { n: 1 } } } },
    }),
    included: [user({ attributes: { resourceIdObjMeta: 'attribute' } })],
}));
addBody('two attribute names that convert to one', () => ({ data: post({ attributes: { 'foo-bar': 1, fooBar: 2 } }) }));

/** fieldsRemap is new in 2.0: 1.14.0 ignores the option. */
const addRemappedBody = (name: string, fieldsRemap: object, createBody: () => unknown) => {
    add(name, ({ Jsona }) => new Jsona({ fieldsRemap } as never).deserialize(createBody() as never));
    add(`${name} (switch case)`, ({ Jsona, SwitchCaseJsonMapper }) =>
        new Jsona({ jsonPropertiesMapper: new SwitchCaseJsonMapper({ fieldsRemap } as never) }).deserialize(createBody() as never));
};
addRemappedBody('fieldsRemap of attributes and relationships named type', { attributes: { type: 'kind' }, relationships: { type: 'kindModel' } }, () => ({
    data: post({ attributes: { type: 'line', id: 'own' }, relationships: { type: { data: { type: 'user', id: '2' } } } }), included: [user()],
}));
addRemappedBody('fieldsRemap to the name of a plain attribute', { attributes: { type: 'title' } }, () => ({
    data: post({ attributes: { title: 'plain', type: 'remapped' } }),
}));
addRemappedBody('fieldsRemap of a relationship to the name of an attribute', { relationships: { type: 'kindModel' } }, () => ({
    data: post({ attributes: { kindModel: 'attribute' }, relationships: { type: { data: { type: 'user', id: '2' } } } }), included: [user()],
}));

// --- many links with their own meta ---

const createUuid = (index: number) => `00000000-0000-4000-8000-${index.toString().padStart(12, '0')}`;
const createAttributes = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`attr-${i}`, `value ${i}`]));
const kebabNames = ['first-name', 'last-name', 'created-at', 'updated-at', 'short-description', 'unit-price', 'stock-quantity', 'shipping-weight', 'is-published', 'category-code'];
/** Field names as an API in kebab case sends them, which SwitchCaseJsonMapper converts. */
const createKebabAttributes = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [
    `${kebabNames[i % kebabNames.length]}${i >= kebabNames.length ? `-${Math.floor(i / kebabNames.length)}` : ''}`, `value ${i}`,
]));

/** A case per built-in JSON mapper, whose result is a digest: comparing the whole graph would take longer than building it. */
const addLargeBody = (name: string, createBody: () => unknown, createDigest: (models: TJsonaModel[]) => unknown) => {
    add(name, ({ Jsona }) => createDigest(new Jsona().deserialize(createBody() as never) as TJsonaModel[]));
    add(`${name} (switch case)`, ({ Jsona, SwitchCaseJsonMapper }) =>
        createDigest(new Jsona({ jsonPropertiesMapper: new SwitchCaseJsonMapper() }).deserialize(createBody() as never) as TJsonaModel[]));
};

/** Every user links every group with its own join date; every group lists its members. */
const createMembership = (users: number, groups: number, createId: (index: number) => string) => {
    const range = (length: number) => Array.from({ length }, (_, i) => i);
    return {
        data: range(users).map((u) => ({
            type: 'users', id: createId(u), attributes: createKebabAttributes(8),
            relationships: { groups: { data: range(groups).map((g) => ({ type: 'groups', id: createId(g), meta: { 'joined-at': u } })) } },
        })),
        included: range(groups).map((g) => ({
            type: 'groups', id: createId(g), attributes: createKebabAttributes(8),
            relationships: { members: { data: range(users).map((u) => ({ type: 'users', id: createId(u) })) } },
        })),
    };
};
const addMembership = (users: number, groups: number, createId: (index: number) => string, idLabel: string) => {
    addLargeBody(`${users} users in ${groups} groups, meta on every link, ${idLabel} ids`, () => createMembership(users, groups, createId), (models) =>
        models.map(({ id, groups: linked }) => [id, linked.map((group: TJsonaModel) => [
            group.id, group.resourceIdObjMeta, Object.keys(group).length, group.members.length, group.members.at(-1).id, group.members[0].groups.length,
        ])]));
};
addMembership(155, 1, createUuid, 'uuid');
addMembership(338, 1, String, 'short');
addMembership(100, 5, createUuid, 'uuid');
addMembership(300, 5, createUuid, 'uuid');
addMembership(1000, 1, createUuid, 'uuid');

/** Orders linking a catalog, each link with its own quantity and line. */
const addOrders = (orders: number, linksPerOrder: number, products: number, attributesPerProduct: number, createId = createUuid) => {
    const name = `${orders} orders with ${linksPerOrder} links each to ${products} products of ${attributesPerProduct} fields, meta on every link`;
    addLargeBody(name, () => ({
        data: Array.from({ length: orders }, (_, order) => ({
            type: 'orders', id: createId(order), relationships: {
                items: { data: Array.from({ length: linksPerOrder }, (_, i) => ({ type: 'products', id: createId((order * 7 + i) % products), meta: { quantity: i + 1, line: order * linksPerOrder + i } })) },
            },
        })),
        included: Array.from({ length: products }, (_, i) => ({ type: 'products', id: createId(i), attributes: createKebabAttributes(attributesPerProduct) })),
    }), (models) => {
        const items: TJsonaModel[] = models.flatMap((model) => model.items);
        return [items.length, items.every((item, line) => item.resourceIdObjMeta.line === line && Object.keys(item).length === attributesPerProduct + 3)];
    });
};
addOrders(1200, 1, 1, 1000); // 1.2 million copied fields in a small body
addOrders(2000, 20, 100, 50); // 2 million in a large one
// four bodies from the review of 1.14.5, short ids
addOrders(200, 10, 5, 80, String);
addOrders(300, 10, 20, 60, String);
addOrders(1000, 5, 50, 80, String);
addOrders(2000, 1, 1, 80, String);

add('a chain of 1500 linked resources', ({ Jsona }) => {
    const createNode = (index: number) => ({
        type: 'node', id: index.toString(), attributes: { index }, relationships: { next: { data: index < 1500 ? { type: 'node', id: (index + 1).toString() } : null } },
    });
    let node = new Jsona().deserialize({ data: createNode(0), included: Array.from({ length: 1500 }, (_, i) => createNode(i + 1)) }) as TJsonaModel;
    let length = 0;
    for (; node.next; node = node.next) length += 1;
    return length;
});

for (const [label, id] of [['0', 0], ['""', ''], ['null', null], ['"5"', '5']] as const) {
    add(`two links to one resource with id ${label}: the same model object`, ({ Jsona }) => {
        const [first, second] = new Jsona().deserialize({
            data: ['1', '2'].map((postId) => post({ id: postId, relationships: { author: { data: { type: 'user', id } } } })), included: [user({ id })],
        } as never) as TJsonaModel[];
        return first.author === second.author;
    });
}

// --- application code built on the library ---

const linkedBody = () => ({ data: post({ relationships: { author: { data: { type: 'user', id: '2' } } } }), included: [user()] });
add('a JsonDeserializer subclass that reads buildIncludedInObject by type + id', ({ Jsona, JsonDeserializer }) => {
    class Custom extends JsonDeserializer {
        buildDataFromIncludedOrData(id: string | number, type: string) {
            return this.buildIncludedInObject()[type + id] || { id, type };
        }
    }
    return new Jsona({ JsonDeserializer: Custom }).deserialize(linkedBody());
});
add('a JsonDeserializer subclass that reads buildDataInObject by type + id', ({ Jsona, JsonDeserializer }) => {
    class Custom extends JsonDeserializer {
        buildDataFromIncludedOrData(id: string | number, type: string) {
            return this.buildDataInObject()[type + id] || { id, type };
        }
    }
    return new Jsona({ JsonDeserializer: Custom }).deserialize({ data: [linkedBody().data, user()] });
});
add('a JsonDeserializer subclass that builds its own map by type + id', ({ Jsona, JsonDeserializer }) => {
    class Custom extends JsonDeserializer {
        buildIncludedInObject() {
            return { user2: user({ attributes: { name: 'from the subclass' } }) };
        }
    }
    return new Jsona({ JsonDeserializer: Custom }).deserialize(linkedBody());
});
add('a JsonDeserializer subclass that hides included records', ({ Jsona, JsonDeserializer }) => {
    class Custom extends JsonDeserializer {
        buildIncludedInObject() { return {}; }
    }
    return new Jsona({ JsonDeserializer: Custom }).deserialize(linkedBody());
});
add('a JsonDeserializer subclass that hides an included record whose type and id join to toString', ({ Jsona, JsonDeserializer }) => {
    class Custom extends JsonDeserializer {
        buildIncludedInObject() { return {}; }
    }
    return new Jsona({ JsonDeserializer: Custom }).deserialize({
        data: post({ relationships: { author: { data: { type: 'to', id: 'String' } } } }), included: [user({ type: 'to', id: 'String' })],
    });
});
add('a JsonDeserializer subclass that takes an array body', ({ Jsona, JsonDeserializer }) => {
    class Custom extends JsonDeserializer {
        setJsonParsedObject(body: unknown) { super.setJsonParsedObject({ data: body } as never); }
    }
    return new Jsona({ JsonDeserializer: Custom }).deserialize([post()] as never);
});
add('a cache that never returns a model: two links give the same model object', ({ Jsona }) => {
    class NoCache {
        getCachedModel() { return null; }
        handleModel() {}
        createCacheKey() { return ''; }
    }
    const [first, second] = new Jsona({ DeserializeCache: NoCache }).deserialize({
        data: ['1', '2'].map((id) => post({ id, relationships: { author: { data: { type: 'user', id: '2' } } } })), included: [user()],
    }) as TJsonaModel[];
    return first.author === second.author;
});
add('a ModelPropertiesMapper subclass that calls hasOwnProperty on super.getRelationships', ({ Jsona, ModelPropertiesMapper }) => {
    class Custom extends ModelPropertiesMapper {
        getRelationships(model: TJsonaModel) {
            const relationships = super.getRelationships(model);
            return relationships?.hasOwnProperty('author') ? { ...relationships, extra: null } : relationships;
        }
    }
    return new Jsona({ modelPropertiesMapper: new Custom() }).serialize({ stuff: { type: 'post', id: '1', author: null, relationshipNames: ['author'] } });
});
for (const mapperName of ['ModelPropertiesMapper', 'SwitchCaseModelMapper'] as const) {
    add(`${mapperName}.getRelationships returns a plain object`, (library) =>
        new library[mapperName]().getRelationships({ type: 'post', author: null, relationshipNames: ['author'] }));
}

// --- serialize ---

const author = () => ({ type: 'user', id: '2', name: 'b' });
const stuff = (members: object) => ({ type: 'post', id: '1', title: 'a', ...members });
addStuff('an ordinary model with includes', () => stuff({
    author: { ...author(), town: { type: 'town', id: '7' }, relationshipNames: ['town'] }, tags: [{ type: 'tag', id: '1' }, { type: 'tag', id: '2' }],
    cover: null, relationshipNames: ['author', 'tags', 'cover'],
}), ['author.town', 'tags', 'missing']);
addStuff('a model with meta, links and resourceIdObjMeta', () => stuff({ meta: { m: 1 }, links: { self: '/posts/1' }, resourceIdObjMeta: { n: 1 } }));
addStuff('a model with fields kept aside', () => stuff({
    nonStandardAttributes: { type: 'line', title: 'aside' }, nonStandardRelationships: { type: author() }, author: author(), relationshipNames: ['author'],
}), ['type']);
addStuff('a collection sharing an included model', () => [stuff({ author: author(), relationshipNames: ['author'] }), stuff({ id: '2', author: author(), relationshipNames: ['author'] })], ['author']);
for (const [label, identity] of [['without type', {}], ['with type null', { type: null }], ['with type ""', { type: '' }], ['with a numeric type', { type: 7 }]] as const) {
    const related = (id: string) => ({ ...identity, id });
    addStuff(`related models ${label}`, () => stuff({ tags: [related('7'), { type: 'tag', id: '8' }], author: related('5'), relationshipNames: ['tags', 'author'] }));
    addStuff(`related models ${label}, included`, () => stuff({ author: related('5'), relationshipNames: ['author'] }), ['author']);
    addStuff(`a model ${label}`, () => ({ ...related('1'), title: 'a' }));
}
addStuff('several related models without id, included', () => stuff({
    tags: [{ type: 'tag', n: 1 }, { type: 'tag', n: 2 }], author: { type: 'tag', id: 1 }, relationshipNames: ['tags', 'author'],
}), ['tags', 'author']);
addStuff('a related model on the prototype of the model', () => Object.assign(Object.create({ author: author() }), stuff({ relationshipNames: ['author'] })));
addStuff('a related model from a class getter', () => new (class {
    type = 'post';
    relationshipNames = ['author'];
    get author() { return author(); }
})());
addStuff('a related model from a Proxy get trap', () => new Proxy(stuff({ relationshipNames: ['author'] }), {
    get: (target, key) => (key === 'author' ? author() : Reflect.get(target, key)),
}));
addStuff('camel-case names in an included model', () => stuff({
    myUser: { ...author(), userID: 1, fooBar: { innerKey: 1 }, myTown: { type: 'town', id: '7' }, relationshipNames: ['myTown'] }, relationshipNames: ['myUser'],
}), ['myUser', 'my-user', 'my-user.my-town']);
add('SwitchCaseModelMapper without switchAttributes, an included model', ({ Jsona, SwitchCaseModelMapper }) =>
    new Jsona({ modelPropertiesMapper: new SwitchCaseModelMapper({ switchAttributes: false }) }).serialize({
        stuff: stuff({ fooBar: 1, author: { ...author(), fooBar: 1 }, relationshipNames: ['author'] }), includeNames: ['author'],
    }));
for (const names of [['constructor'], ['toString'], ['__proto__'], 'author'] as const) {
    addStuff(`relationshipNames ${JSON.stringify(names)}`, () => stuff({ author: author(), relationshipNames: names }));
}

// --- Redux ---

addRedux('Redux: linked entities', () => ({
    post: {
        1: { id: '1', attributes: { title: 'a' }, relationships: { author: { data: { type: 'user', id: '2' } }, tags: { data: [{ type: 'tag', id: '1' }] } } },
        2: { id: 2, attributes: { title: 'b' }, relationships: { author: { data: { type: 'user', id: 2 } }, cover: { data: null } } },
    },
    user: { 2: { id: '2', attributes: { name: 'b' }, relationships: { favourite: { data: { type: 'post', id: '1' } } } } },
}));
addRedux('Redux: attributes and relationships named type and id', () => ({
    post: { 1: { id: '1', attributes: { type: 'line', id: 'own' }, relationships: { type: { data: { type: 'user', id: '2' } } } } }, user: { 2: { id: '2' } },
}));
addRedux('Redux: unknown entity type', () => ({}));
for (const entityIds of ['1', 1, ['1', '9'], '9', []] as const) {
    addRedux(`Redux: entityIds ${JSON.stringify(entityIds)}`, () => ({ post: { 1: { id: '1' }, 2: { id: '2' } } }), { entityIds });
}
addRedux('Redux: a numeric entity type', () => ({ 5: { 1: { id: '1' } } }), { entityType: 5 });
for (const [label, create] of looseValues) {
    addRedux(`Redux linkage ${label}`, () => ({ post: { 1: { id: '1', relationships: { author: { data: create() } } } } }));
    addRedux(`Redux relationship ${label}`, () => ({ post: { 1: { id: '1', relationships: { author: create() } } } }));
    for (const member of ['attributes', 'relationships']) {
        addRedux(`Redux ${member} ${label}`, () => ({ post: { 1: { id: '1', [member]: create() } } }));
    }
}

// --- attacks the 1.14.1 – 1.14.4 releases closed ---

addBody('attack: __proto__ as attribute and relationship', () => JSON.parse(
    '{"data": {"type": "post", "id": "1", "attributes": {"__proto__": {"isAdmin": true}}, "relationships": {"__proto__": {"data": {"type": "user", "id": "2"}}}}}',
));
addBody('attack: item/11 and item1/1 share type + id', () => ({
    data: post({ relationships: { author: { data: { type: 'item', id: '11' } } } }), included: [{ type: 'item1', id: '1', attributes: { name: 'other' } }],
}));
addBody('attack: blog/posts-1 and blog-posts/1 share a cache key', () => ({
    data: [{ type: 'blog', id: 'posts-1', attributes: { n: 1 } }, { type: 'blog-posts', id: '1', attributes: { n: 2 } }],
}));
addStuff('attack: item/11 and item1/1 in included', () => stuff({
    first: { type: 'item', id: '11' }, second: { type: 'item1', id: '1' }, relationshipNames: ['first', 'second'],
}), ['first', 'second']);
add('attack: one wide resource behind 2000 different metas', ({ Jsona }) => (new Jsona().deserialize({
    data: { type: 'list', id: '1', relationships: { items: { data: Array.from({ length: 2000 }, (_, n) => ({ type: 'item', id: '1', meta: { n } })) } } },
    included: [{ type: 'item', id: '1', attributes: Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`a${i}`, i])) }],
}) as TJsonaModel).items.length);
