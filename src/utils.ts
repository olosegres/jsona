import {
    TJsonaIncludeNamesChain,
    TJsonaNormalizedIncludeNamesTree
} from './JsonaTypes';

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

export function jsonParse(stringified: string): Object {
    let parsed;

    try {
        parsed = JSON.parse(stringified);
    } catch (e) {
        parsed = {};
        console.warn(e);
    }

    return parsed;
}

/** A plain record: its prototype is Object.prototype or none. Decided by the real prototype, never by a `constructor` field. */
export const isPlainObject = (val: unknown): val is Object => {
    if (!val || typeof val !== 'object') {
        return false;
    }
    const prototype = Object.getPrototypeOf(val);
    return prototype === Object.prototype || prototype === null;
};