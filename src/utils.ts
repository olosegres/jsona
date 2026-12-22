import {
    TJsonaFieldsRemap,
    TJsonaIncludeNamesChain,
    TJsonaModel,
    TJsonaNormalizedIncludeNamesTree,
    TJsonApiData,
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

type TResourceMembers = Pick<TJsonApiData, 'attributes' | 'relationships'>;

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

/** One section of a checked fieldsRemap: lookups without prototype, both ways. */
export type TFieldsRemapSection = {
    toModel: { [jsonName: string]: string },
    toJson: { [modelName: string]: string },
};

/** A checked fieldsRemap, built once per mapper. */
export type TNormalizedFieldsRemap = {
    attributes: TFieldsRemapSection,
    relationships: TFieldsRemapSection,
    /** Model names of both sections: a plain field never takes one. */
    targets: Set<string>,
};

const fieldsRemapSections = ['attributes', 'relationships'] as const;

const createFieldsRemapError = (problem: string): Error => new Error(`Jsona: invalid fieldsRemap, ${problem}`);

/**
 * Checks a fieldsRemap and copies it into lookups without prototype. Throws, naming fieldsRemap, on anything serialize could not map
 * back or the mapper would overwrite: a target that is not a non-empty string, `__proto__` on either side, a target among
 * `reservedNames`, or two sources with one target.
 */
export function normalizeFieldsRemap(fieldsRemap: TJsonaFieldsRemap | undefined, reservedNames: readonly string[]): TNormalizedFieldsRemap | undefined {
    if (fieldsRemap === undefined) {
        return undefined;
    }
    if (!isPlainObject(fieldsRemap)) {
        throw createFieldsRemapError('it must be a plain object with the sections "attributes" and "relationships"');
    }
    const unknownSections = Object.keys(fieldsRemap).filter((key) => (fieldsRemapSections as readonly string[]).indexOf(key) === -1);
    if (unknownSections.length) {
        throw createFieldsRemapError(`unknown section "${unknownSections[0]}", only "attributes" and "relationships" are read`);
    }

    const targets = new Set<string>();
    const createSection = (sectionName: typeof fieldsRemapSections[number]): TFieldsRemapSection => {
        const section = { toModel: createLookupObject<string>(), toJson: createLookupObject<string>() };
        const names = fieldsRemap[sectionName];
        if (names === undefined) {
            return section;
        }
        // a plain object: `{ __proto__: { type: 'kind' } }` written as a literal sets the prototype, Object.keys would not see it
        if (!isPlainObject(names)) {
            throw createFieldsRemapError(`"${sectionName}" must be a plain object of field names`);
        }
        for (const jsonName of Object.keys(names)) {
            const modelName: unknown = names[jsonName];
            if (checkIsPrototypeSetterKey(jsonName)) {
                throw createFieldsRemapError(`${sectionName} "__proto__" can not be remapped`);
            }
            if (typeof modelName !== 'string' || !modelName) {
                throw createFieldsRemapError(`the new name of ${sectionName} "${jsonName}" must be a non-empty string`);
            }
            if (checkIsPrototypeSetterKey(modelName) || reservedNames.indexOf(modelName) !== -1) {
                throw createFieldsRemapError(`${sectionName} "${jsonName}" can not be named "${modelName}", Jsona uses that name itself`);
            }
            if (targets.has(modelName)) {
                throw createFieldsRemapError(`two fields are named "${modelName}", serialize could not tell them apart`);
            }
            targets.add(modelName);
            section.toModel[jsonName] = modelName;
            section.toJson[modelName] = jsonName;
        }
        return section;
    };

    return { attributes: createSection('attributes'), relationships: createSection('relationships'), targets };
}
