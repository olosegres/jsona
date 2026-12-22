import {
    TJsonaIncludeNamesChain,
    TJsonaModel,
    TJsonaNormalizedIncludeNamesTree,
    TJsonApiData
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
 * A model's field for a name that may come from input: its own, or inherited data (a class getter, a base object, a Proxy's `get`).
 * Never an inherited function (a class's `constructor` and methods) nor a member of Object.prototype: those read as undefined.
 */
export function getModelProperty(model: TJsonaModel, key: string): unknown {
    const value = model[key];
    if (Object.prototype.hasOwnProperty.call(model, key)) {
        return value;
    }
    return typeof value === 'function' || value === Object.prototype[key] ? undefined : value;
}

/** JSON:API reserves these names for the resource itself: no attribute or relationship may be named `type` or `id`. */
const reservedMemberNames = ['type', 'id'];

/** Once per process (per loaded build, should an application load both), so a busy server does not log it for every body. */
let isReservedNameWarningShown = false;

/** The model's own `type` and `id` values; a lazy relationship getter reads as undefined and is not run. */
function getModelIdentity(model: TJsonaModel): unknown[] {
    return reservedMemberNames.map((name) => Object.getOwnPropertyDescriptor(model, name)?.value);
}

type TResourceMembers = Pick<TJsonApiData, 'attributes' | 'relationships'>;

function checkHasReservedName(members: unknown): boolean {
    return Boolean(members) && typeof members === 'object'
        && (Object.prototype.hasOwnProperty.call(members, 'type') || Object.prototype.hasOwnProperty.call(members, 'id'));
}

/**
 * The model's identity for warnIfIdentityReplaced, or undefined when there is nothing to warn about: no attribute or relationship is
 * named `type` or `id`, as in almost every resource, or the warning was shown. Reading it for each resource slowed large bodies down.
 */
export function getReplaceableIdentity(model: TJsonaModel, { attributes, relationships }: TResourceMembers): unknown[] | undefined {
    const isReplaceable = !isReservedNameWarningShown && (checkHasReservedName(attributes) || checkHasReservedName(relationships));
    return isReplaceable ? getModelIdentity(model) : undefined;
}

/**
 * Warns, once, when an attribute or relationship named `type` or `id` replaced the model's own. Judged by the model itself, so a
 * custom mapper that puts the value elsewhere gets no warning. Quotes nothing from the body, which may hold personal data.
 * @param identity getReplaceableIdentity of the model before its attributes and relationships were set
 */
export function warnIfIdentityReplaced(
    model: TJsonaModel,
    identity: unknown[] | undefined,
    { attributes, relationships }: TResourceMembers,
): void {
    if (!identity || isReservedNameWarningShown) {
        return;
    }
    const currentIdentity = getModelIdentity(model);
    const isIdentityReplaced = reservedMemberNames.some((name, index) =>
        currentIdentity[index] !== identity[index]
        && [attributes, relationships].some((members) => getOwnProperty(members, name) !== undefined)
    );
    if (!isIdentityReplaced) {
        return;
    }
    isReservedNameWarningShown = true;
    console.warn(
        'Jsona: an attribute or relationship named "type" or "id" replaced the type or id of its model. JSON:API reserves these '
        + 'names, so the payload breaks the specification. In jsona 2.0 the model will keep its own type and id, and the properties '
        + 'mapper will get the clashing value instead. This warning is shown once.'
    );
}

/** Whether the deserializer keeps the models of a resource, so that a link to it costs a lookup, not a new model. */
export function checkHasMembersToBuild({ attributes, relationships }: TResourceMembers): boolean {
    return Boolean(attributes || relationships);
}

/** What serialize requires of a resource object's `type`: a non-empty string. */
export function checkIsValidResourceType(type: unknown): type is string {
    return typeof type === 'string' && type.length > 0;
}

/**
 * Whether `type` or `id` from input is a single value. An object or an array would reach the application's database queries as an
 * operator (`{"$ne": null}`). Anything else passes, absent and wrongly typed values too: APIs send them, and they do no harm.
 */
export function checkIsScalar(value: unknown): boolean {
    return value === null || (typeof value !== 'object' && typeof value !== 'function');
}

/**
 * An `id` is a single value, or an instance whose class has its own toString, as database drivers use (ObjectId): JSON never gives
 * one. A plain object of any realm, a Map or an array is refused, whatever `toString` field it carries.
 */
export function checkIsValidResourceId(id: unknown): boolean {
    if (checkIsScalar(id)) {
        return true;
    }
    if (typeof id !== 'object' || Array.isArray(id)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(id);
    let root = prototype;
    while (root && Object.getPrototypeOf(root)) {
        root = Object.getPrototypeOf(root);
    }
    return prototype !== root && typeof prototype.toString === 'function' && prototype.toString !== root.toString;
}

/**
 * The key of a resource by its type and id, for every lookup and cache. The type's length goes first, so no pair reads as another
 * ("item" + "11" and "item1" + "1", or "blog" + "posts-1" and "blog-posts" + "1", used to). A number and the same digits as a string
 * share the key, as they always did; an absent type or id gives a key that no present one gives.
 */
export function createResourceKey(type: unknown, id: unknown): string {
    const typeName = String(type);
    const typePart = type === undefined || type === null ? `?${typeName}` : `${typeName.length}:${typeName}`;
    return id === undefined || id === null ? `${typePart}?${id}` : `${typePart}:${String(id)}`;
}

/** The meta's content as a Map key, or the meta itself when it can not be serialized (a BigInt, a failing toJSON). Never logs it. */
export function createMetaKey(meta: unknown): unknown {
    try {
        return JSON.stringify(meta) ?? meta;
    } catch {
        return meta;
    }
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
 * Parses a body. Invalid JSON gives an empty document and a warning that quotes nothing from the body: the SyntaxError's message
 * carries a fragment of the input (a password, a token).
 */
export function jsonParse(stringified: string): unknown {
    try {
        return JSON.parse(stringified);
    } catch {
        console.warn('Jsona: deserialize got a string that is not valid JSON, the result is undefined');
        return {};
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