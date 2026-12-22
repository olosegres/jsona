import {
    TJsonaIncludeNamesChain,
    TJsonaNormalizedIncludeNamesTree
} from './JsonaTypes.js';

/**
 * The one key whose assignment (`object[key] = value`) changes an ordinary object's prototype instead of adding a property.
 * Never a valid JSON:API member name (a member name cannot start or end with "_"), so input carrying it is dropped.
 */
const prototypeSetterKey = '__proto__';

export function checkIsPrototypeSetterKey(key: unknown): boolean {
    return key === prototypeSetterKey;
}

/** A name that may be read from and written to an object as a key: a string, never "__proto__" (no coercion at access time). */
export function checkIsSafeKey(key: unknown): key is string {
    return typeof key === 'string' && !checkIsPrototypeSetterKey(key);
}

/**
 * Whether `key` is a model's own field or a getter its class defines. Any other inherited member never counts: a class's
 * `constructor` and methods, or `toString` / `hasOwnProperty` from Object.prototype.
 */
export function checkHasModelProperty(model: unknown, key: string): boolean {
    if (!model || typeof model !== 'object') {
        return false;
    }
    if (Object.prototype.hasOwnProperty.call(model, key)) {
        return true;
    }
    for (let current = Object.getPrototypeOf(model); current && current !== Object.prototype; current = Object.getPrototypeOf(current)) {
        const descriptor = Object.getOwnPropertyDescriptor(current, key);
        if (descriptor) {
            return typeof descriptor.get === 'function';
        }
    }
    return false;
}

/** JSON:API reserves these names for the resource itself: no attribute or relationship may be named `type` or `id`. */
const reservedMemberNames = ['type', 'id'];

export function checkIsReservedMemberName(name: unknown): boolean {
    return reservedMemberNames.indexOf(name as string) !== -1;
}

/**
 * Attributes without `type` and `id`, which would otherwise overwrite the model's own (a body checked for id 5 would update id 999).
 * The same object when it has neither, or when it is not an object at all.
 */
export function omitReservedMembers<T>(members: T): T {
    if (!members || typeof members !== 'object' || !Object.keys(members).some(checkIsReservedMemberName)) {
        return members;
    }
    // fromEntries defines own properties: a "__proto__" entry stays an ordinary key here and is dropped by the mapper later.
    return Object.fromEntries(Object.entries(members).filter(([name]) => !checkIsReservedMemberName(name))) as T;
}

/** A resource's `type`: a non-empty string (JSON:API), so no mapper ever gets a number or an object to change the case of. */
export function checkIsValidResourceType(type: unknown): type is string {
    return typeof type === 'string' && type.length > 0;
}

/**
 * A resource's `id`: a string, or a number as the library always accepted; absent (undefined or null) for a resource the client
 * creates. Never an object or an array, which would reach the application's database queries as an operator (`{"$ne": null}`).
 */
export function checkIsValidResourceId(id: unknown): boolean {
    return id === undefined || id === null || typeof id === 'string' || typeof id === 'number';
}

/**
 * The key of a resource by its type and id, for every lookup and cache. The type's length goes first, so no pair reads as another
 * ("item" + "11" and "item1" + "1", or "blog" + "posts-1" and "blog-posts" + "1", used to). A number id and the same id as a string
 * share the key, as they always did; an absent id (undefined or null) gives a key no present id can give.
 */
export function createResourceKey(type: unknown, id: unknown): string {
    const typeName = String(type);
    const typePart = `${typeName.length}:${typeName}`;
    return id === undefined || id === null ? typePart : `${typePart}:${String(id)}`;
}

/** An object for lookups by keys that come from input: no prototype, so no key resolves to an inherited member. */
export function createLookupObject<T = unknown>(): { [key: string]: T } {
    return Object.create(null);
}

/** `object[key]` only when `key` is the object's own property: inherited members (`constructor`, `toString`, …) read as undefined. */
export function getOwnProperty<T = any>(object: unknown, key: string | number): T | undefined {
    if (!object || (typeof object !== 'object' && typeof object !== 'function')) {
        return undefined;
    }
    return Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;
}

/**
 * Adds a dot-separated include path ("town.country") to an include tree. Nodes have no prototype and existing nodes are read as own
 * properties only, so relationships named `constructor` or `prototype` are ordinary names; a path with a `__proto__` step is skipped.
 */
export function createIncludeNamesTree(
    namesChain: TJsonaIncludeNamesChain,
    includeTree: TJsonaNormalizedIncludeNamesTree,
): void {
    const names = namesChain.split('.');

    if (names.some(checkIsPrototypeSetterKey)) {
        return;
    }

    let currentTree = includeTree;

    names.forEach((name, index) => {
        if (index === names.length - 1) {
            currentTree[name] = null;
            return;
        }

        const subTree =
            getOwnProperty<TJsonaNormalizedIncludeNamesTree | null>(currentTree, name) ||
            createLookupObject<TJsonaNormalizedIncludeNamesTree | null>();
        currentTree[name] = subTree;
        currentTree = subTree;
    });
}

/**
 * Parses a body. Invalid JSON throws an error of its own that quotes nothing from the body: the SyntaxError's message carries a
 * fragment of the input (a password, a token), and logging it or returning an empty result would hide that the body was broken.
 */
export function jsonParse(stringified: string): unknown {
    try {
        return JSON.parse(stringified);
    } catch {
        throw new Error('Jsona can not deserialize, body is not valid JSON');
    }
}

/** A non-null object that is not an array: the only shape a JSON:API document, resource object or resource identifier may have. */
export function checkIsRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** A plain record: its prototype is Object.prototype or none. Decided by the real prototype, never by a `constructor` field. */
export const isPlainObject = (val: unknown): val is Object => {
    if (!val || typeof val !== 'object') {
        return false;
    }
    const prototype = Object.getPrototypeOf(val);
    return prototype === Object.prototype || prototype === null;
};