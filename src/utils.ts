import {
    TJsonaIncludeNamesChain,
    TJsonaNormalizedIncludeNamesTree
} from './JsonaTypes';

/**
 * The one key whose assignment (`object[key] = value`) changes an ordinary object's prototype instead of adding a property.
 * Never a valid JSON:API member name (a member name cannot start or end with "_"), so input carrying it is dropped.
 */
const prototypeSetterKey = '__proto__';

/** Names that lead from an ordinary object to a prototype: never a step of an include path. */
const prototypePathNames = new Set([prototypeSetterKey, 'constructor', 'prototype']);

export function checkIsPrototypeSetterKey(key: string): boolean {
    return key === prototypeSetterKey;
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
 * Adds a dot-separated include path ("town.country") to an include tree. A path with a prototype-related step (`__proto__`,
 * `constructor`, `prototype`) is skipped whole; the tree's nodes have no prototype, and existing nodes are read as own properties.
 */
export function createIncludeNamesTree(
    namesChain: TJsonaIncludeNamesChain,
    includeTree: TJsonaNormalizedIncludeNamesTree,
): void {
    const names = namesChain.split('.');

    if (names.some((name) => prototypePathNames.has(name))) {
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

/** Whether an include tree's own key may be followed: prototype-related names never are. */
export function checkIsSafeIncludeName(name: string): boolean {
    return !prototypePathNames.has(name);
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

// https://github.com/30-seconds/30-seconds-of-code/blob/master/snippets/isPlainObject.md
export const isPlainObject = (val: unknown): val is Object => !!val && typeof val === 'object' && val.constructor === Object;