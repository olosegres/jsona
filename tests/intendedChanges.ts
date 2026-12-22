/** Inputs of compatibilityCorpus.ts whose result differs from 1.14.0 on purpose: why, and the exact outcome now. */
type TIntendedChange = { why: string, now: { value: unknown } | 'threw' };

export const intendedChanges: Record<string, TIntendedChange> = {};

const intend = (why: string, outcomes: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(outcomes)) intendedChanges[name] = { why, now: { value } };
};
const intendError = (why: string, names: string[]) => {
    for (const name of names) intendedChanges[name] = { why, now: 'threw' };
};
/** The same outcome with both built-in mappers. */
const withSwitchCase = (outcomes: Record<string, unknown>) => ({
    ...outcomes, ...Object.fromEntries(Object.entries(outcomes).map(([name, value]) => [`${name} (switch case)`, value])),
});

const post = { type: 'post', id: '1', title: 'a' };
const withAuthor = (author: unknown) => ({ ...post, author, relationshipNames: ['author'] });

// --- security ---

const objectIdentities = ['{}', '{"$ne":null}', '[]', '["1"]'];
intendError('an object or an array as type or id would reach database queries as an operator', objectIdentities.flatMap((label) => [
    ...['type', 'id'].flatMap((member) => [
        `${member} ${label}`, `linkage ${member} ${label}, included the same`, `linkage ${member} ${label}, not included`,
        `Redux linkage ${member} ${label}`, `Redux linkage ${member} ${label} (lazy)`,
        `Redux linkage list with ${member} ${label}`, `Redux linkage list with ${member} ${label} (lazy)`,
    ]),
    // the same with `type` failed in 1.14.0 already
    `id ${label} (switch case)`, `linkage id ${label}, included the same (switch case)`, `linkage id ${label}, not included (switch case)`,
]));
intendError('copying one wide resource per linkage meta exhausts the memory, so that work is limited', ['attack: one wide resource behind 2000 different metas']);
intend('1.14.0 took one resource for another whose type and id read the same when joined', {
    ...withSwitchCase({
        'attack: item/11 and item1/1 share type + id': withAuthor({ type: 'item', id: '11' }),
        'linkage id null, included id "null"': withAuthor({ type: 'user', id: null }),
    }),
    'attack: blog/posts-1 and blog-posts/1 share a cache key': [{ type: 'blog', id: 'posts-1', n: 1 }, { type: 'blog-posts', id: '1', n: 2 }],
    'attack: blog/posts-1 and blog-posts/1 share a cache key (switch case)': [{ type: 'blog', id: 'posts-1', n: 1 }, { type: 'blogPosts', id: '1', n: 2 }],
    'attack: item/11 and item1/1 in included': {
        data: {
            type: 'post', id: '1', attributes: { title: 'a' },
            relationships: { first: { data: { type: 'item', id: '11' } }, second: { data: { type: 'item1', id: '1' } } },
        },
        included: [{ type: 'item', id: '11', attributes: {} }, { type: 'item1', id: '1', attributes: {} }],
    },
});
intend('names from input never read functions a model inherits; 1.14.0 sent them as relationships', withSwitchCase(Object.fromEntries(
    ['constructor', 'toString'].map((name) => [`relationshipNames ["${name}"]`, {
        data: { type: 'post', id: '1', attributes: { title: 'a', author: { type: 'user', id: '2', name: 'b' } } },
    }]),
)));
intend('a link never resolves to a member an index inherits; 1.14.0 built a model of Object.prototype.toString', {
    'a JsonDeserializer subclass that hides an included record whose type and id join to toString': withAuthor({ type: 'to', id: 'String' }),
});
intend('one model per resource and linkage meta, or small bodies cost exponential time (README)', {
    'two links to one resource with id 0: the same model object': true,
    'two links to one resource with id "": the same model object': true,
    'two links to one resource with id null: the same model object': true,
    'a cache that never returns a model: two links give the same model object': true,
});

// --- 1.14.0 failed with a TypeError ---

intend('1.14.0 failed on null here', withSwitchCase({
    "body as the string 'null'": undefined,
    'a relationship null': post,
    'relationships [null]': post,
    'relationships [null] of an included resource': withAuthor({ type: 'user', id: '2', name: 'b' }),
    'included [null]': withAuthor({ type: 'user', id: '2' }),
}));
const nothing = { type: undefined, id: undefined };
intend('SwitchCaseJsonMapper failed on a type that is not a string', {
    ...Object.fromEntries(['{}', 'true', '5', '"abc"'].flatMap((label) => [
        [`data ${label} (switch case)`, nothing], [`linkage ${label} (switch case)`, withAuthor(nothing)],
    ])),
    ...Object.fromEntries(['[1]', '["abc"]'].flatMap((label) => [
        [`data ${label} (switch case)`, [nothing]], [`linkage ${label} (switch case)`, withAuthor([nothing])],
    ])),
    ...Object.fromEntries(([['absent', undefined], ['null', null], ['0', 0], ['5', 5], ['true', true], ['false', false], ['5n', BigInt(5)]] as const).flatMap(([label, type]) => [
        [`type ${label} (switch case)`, { ...post, type }],
        [`linkage type ${label}, included the same (switch case)`, withAuthor({ type, id: '2', name: 'b' })],
        [`linkage type ${label}, not included (switch case)`, withAuthor({ type, id: '2' })],
    ])),
});

// --- fixes of the switch-case mappers (README) ---

intend('nested objects with a constructor field or without prototype change case like any other', {
    'attributes holding a nested constructor field or an object without prototype (switch case)': {
        type: 'post', id: '1', aB: { constructor: 'x', cD: 1 }, eF: { cD: 1 },
    },
});

intend('an included model gets the same conversion as primary data: its relationships are relationships, names change case once', {
    'an ordinary model with includes (switch case)': {
        data: {
            type: 'post', id: '1', attributes: { title: 'a' },
            relationships: { author: { data: { type: 'user', id: '2' } }, tags: { data: [{ type: 'tag', id: '1' }, { type: 'tag', id: '2' }] }, cover: { data: null } },
        },
        included: [
            { type: 'user', id: '2', attributes: { name: 'b' }, relationships: { town: { data: { type: 'town', id: '7' } } } },
            { type: 'town', id: '7', attributes: {} }, { type: 'tag', id: '1', attributes: {} }, { type: 'tag', id: '2', attributes: {} },
        ],
    },
    'camel-case names in an included model (switch case)': {
        data: { type: 'post', id: '1', attributes: { title: 'a' }, relationships: { 'my-user': { data: { type: 'user', id: '2' } } } },
        included: [
            {
                type: 'user', id: '2', attributes: { name: 'b', 'user-iD': 1, 'foo-bar': { 'inner-key': 1 } },
                relationships: { 'my-town': { data: { type: 'town', id: '7' } } },
            },
            { type: 'town', id: '7', attributes: {} },
        ],
    },
    'SwitchCaseModelMapper without switchAttributes, an included model': {
        data: { type: 'post', id: '1', attributes: { title: 'a', fooBar: 1 }, relationships: { author: { data: { type: 'user', id: '2' } } } },
        included: [{ type: 'user', id: '2', attributes: { name: 'b', fooBar: 1 } }],
    },
});

// --- 2.0 (README "Upgrading from 1.x") ---

const standardIdentity = '2.0: the model keeps its own type and id; clashing fields go to nonStandard*';
const user = { type: 'user', id: '2', name: 'b' };
intend(standardIdentity, {
    ...withSwitchCase({
        'attributes named type and id': [
            { type: 'post', id: '1', nonStandardAttributes: { type: 'line', id: 'own' } },
            { ...post, id: '2', relationshipNames: ['note'], note: { type: 'note', id: '9', text: 'x', nonStandardAttributes: { type: 'json' } } },
        ],
        'relationships named type and id': {
            type: 'post', id: '1', nonStandardAttributes: { type: 'line' }, nonStandardRelationships: { type: user, id: null }, relationshipNames: [],
        },
        'an attribute named relationshipNames': { type: 'post', id: '1', n: 1, nonStandardAttributes: { relationshipNames: ['parent', 'child'] } },
        'a relationship named relationshipNames': { ...post, nonStandardRelationships: { relationshipNames: null }, relationshipNames: [] },
        'an attribute and a relationship of one name': { type: 'post', id: '1', author: 'text', nonStandardRelationships: { author: user }, relationshipNames: [] },
        'attributes named meta, links and resourceIdObjMeta': {
            type: 'post', id: '1', meta: { m: 1 }, links: { self: '/posts/1' }, nonStandardAttributes: { meta: 'attribute', links: 'attribute' },
            author: { type: 'user', id: '2', resourceIdObjMeta: { n: 1 }, nonStandardAttributes: { resourceIdObjMeta: 'attribute' } }, relationshipNames: ['author'],
        },
        'fieldsRemap of attributes and relationships named type': {
            type: 'post', id: '1', kind: 'line', nonStandardAttributes: { id: 'own' }, kindModel: user, relationshipNames: ['kindModel'],
        },
        'fieldsRemap to the name of a plain attribute': { type: 'post', id: '1', title: 'remapped', nonStandardAttributes: { title: 'plain' } },
        'fieldsRemap of a relationship to the name of an attribute': {
            type: 'post', id: '1', nonStandardAttributes: { kindModel: 'attribute' }, kindModel: user, relationshipNames: ['kindModel'],
        },
        'a model with meta, links and resourceIdObjMeta': { data: { type: 'post', id: '1', attributes: { title: 'a' } } },
        'a model with fields kept aside': {
            data: {
                type: 'post', id: '1', attributes: { title: 'a', type: 'line' },
                relationships: { author: { data: { type: 'user', id: '2' } }, type: { data: { type: 'user', id: '2' } } },
            },
            included: [{ type: 'user', id: '2', attributes: { name: 'b' } }],
        },
    }),
    'an attribute named relationship-names (switch case)': { type: 'post', id: '1', n: 1, nonStandardAttributes: { 'relationship-names': ['parent', 'child'] } },
    'two attribute names that convert to one (switch case)': { type: 'post', id: '1', fooBar: 1, nonStandardAttributes: { fooBar: 2 } },
    ...Object.fromEntries(['', ' (lazy)'].map((suffix) => [`Redux: attributes and relationships named type and id${suffix}`, [{
        type: 'post', id: '1', nonStandardAttributes: { type: 'line', id: 'own' }, nonStandardRelationships: { type: { type: 'user', id: '2' } }, relationshipNames: [],
    }]])),
});
