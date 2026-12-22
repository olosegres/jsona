import {
    IJsonPropertiesMapper,
    TJsonaModel,
    TJsonaRelationships,
    TJsonApiBody,
    TJsonApiData,
    TJsonApiRelation,
    IJsonaDeserializer,
    IDeserializeCache,
    TResourceIdObj,
    SwitchCaseJsonMapperOptionsType,
} from '../JsonaTypes.js';
import {
    checkHasMembersToBuild,
    checkIsPrototypeSetterKey,
    checkIsScalar,
    checkIsValidResourceId,
    createLookupObject,
    createMetaKey,
    createResourceKey,
    getOwnProperty,
    getReplaceableIdentity,
    isPlainObject,
    warnIfIdentityReplaced,
} from '../utils.js';

/**
 * Repeated models may copy fields, convert nested values and resolve linkages. m linkages with distinct meta to one resource of
 * width w cost m × w, quadratic in the body: a few hundred KB could block a server for minutes or exhaust its memory. So their work
 * may not exceed the floor, or, for a larger body, the factor times the work of the first models, but never more than
 * SIZE_FACTOR units per character of the first models: filler that is cheap to count must not buy repeated work.
 *
 * A unit is the cost of a link to a model already built, about 0.2 µs on a loaded server; the other costs are measured against it.
 * - The floor, under a second, allows 1200 links with their own meta to one resource of 1000 converted fields.
 * - The factor bounds how many times, on average, a resource is built again: 800 users in 8 groups need 200.
 * - SIZE_FACTOR: 800 users in 8 groups need 4.7 units per character; a 1 MB body ends at 6 million units, about 1.5 s.
 * TDeserializeOptions.repeatedModelsWorkLimit replaces all three.
 */
const REPEATED_MODELS_WORK_FLOOR = 4000000;
const REPEATED_MODELS_WORK_FACTOR = 300;
const REPEATED_MODELS_WORK_SIZE_FACTOR = 6;

/** A copied field, or a value inside a converted one. */
const FIELD_WORK = 2;
/** A relationship: built, named and listed on the model. */
const RELATIONSHIP_WORK = 6;
/** The extra cost of a relationship whose name the mapper converts. */
const CONVERTED_RELATIONSHIP_WORK = 2;
/** A link to a resource with neither attributes nor relationships: it creates a model each time. */
const NEW_MODEL_WORK = 14;

/**
 * Resolving a linkage or converting a field name costs a fixed amount until its strings are long: a unit more per this many
 * characters.
 */
const CHARACTERS_PER_WORK_UNIT = 64;

/** What a string costs beyond its fixed cost. */
const countLongString = (value: unknown): number => (typeof value === 'string' ? Math.floor(value.length / CHARACTERS_PER_WORK_UNIT) : 0);

/** A resource object already built at least once: its models by the meta of the linkage that reached it, and what one model costs. */
type TBuiltResource = {
    /** Counted when the resource is built a second time: most never are. */
    work?: number;
    /** The first model is kept apart: most resources never get another, and a Map for each would slow every body down. */
    firstModel?: TJsonaModel;
    firstMetaKey?: unknown;
    otherModels?: Map<unknown, TJsonaModel>;
};

type TCaseConversion = Required<Pick<SwitchCaseJsonMapperOptionsType, 'camelizeAttributes' | 'camelizeRelationships' | 'camelizeMeta'>>;

/**
 * Read the conversions a mapper has turned on from its fields, not its class: the ESM and CommonJS builds each have their
 * own SwitchCaseJsonMapper, and an application may pass Jsona from one build a mapper from the other. A truthy field turns
 * a conversion on, as in SwitchCaseJsonMapper; a custom mapper with such a field is charged as if it converted.
 */
const readCaseConversion = (mapper: IJsonPropertiesMapper): TCaseConversion => {
    const fields = mapper as IJsonPropertiesMapper & SwitchCaseJsonMapperOptionsType;
    return {
        camelizeAttributes: Boolean(fields.camelizeAttributes),
        camelizeRelationships: Boolean(fields.camelizeRelationships),
        camelizeMeta: Boolean(fields.camelizeMeta),
    };
};

/**
 * Match SwitchCase's traversal: strings are passed through, but property names are converted. The mapper remembers the short names
 * it has converted, so a name costs like a copied field, plus its length when it is long.
 */
const countConversion = (value: unknown): number => {
    let work = 1;
    if (Array.isArray(value)) {
        for (const item of value) work += countConversion(item);
    } else if (isPlainObject(value)) {
        for (const key of Object.keys(value)) {
            work += FIELD_WORK + countLongString(key) + countConversion(value[key]);
        }
    }
    return work;
};

/** At most the characters a value takes in JSON, without serializing it (a BigInt or a toJSON would throw). */
const countCharacters = (value: unknown): number => {
    if (typeof value === 'string') {
        return value.length + 2;
    }
    if (Array.isArray(value)) {
        let characters = 1;
        for (const item of value) characters += countCharacters(item) + 1;
        return characters;
    }
    if (value && typeof value === 'object') {
        let characters = 1;
        for (const key of Object.keys(value)) characters += key.length + 4 + countCharacters(value[key]);
        return characters;
    }
    return String(value).length;
};

/**
 * The work of building one more model of a resource. Each repeated parent also repeats its children's lookups, even on cache hits.
 * `countNewModels`: a link to a resource with neither attributes nor relationships creates a model each time, which costs more.
 */
const countResource = (data: TJsonApiData, mapper: IJsonPropertiesMapper, countNewModels?: (item: TResourceIdObj) => number): number => {
    const conversion = readCaseConversion(mapper);
    const { attributes, relationships, meta } = data;
    let work = 1;
    if (attributes) {
        const isConverted = conversion.camelizeAttributes && typeof attributes === 'object';
        work += isConverted ? countConversion(attributes) : FIELD_WORK * Object.keys(attributes).length;
    }
    if (meta && conversion.camelizeMeta) work += countConversion(meta);
    for (const name of Object.keys(relationships || {})) {
        work += RELATIONSHIP_WORK + (conversion.camelizeRelationships ? CONVERTED_RELATIONSHIP_WORK + countLongString(name) : 0);
        const linkage: unknown = relationships[name]?.data;
        if (Array.isArray(linkage)) work += linkage.length;
        for (const item of Array.isArray(linkage) ? linkage : [linkage]) {
            if (item) {
                work += countLongString(String(item.type ?? '') + String(item.id ?? ''));
                work += countNewModels ? countNewModels(item) : 0;
            }
        }
    }

    return work;
};

/** Throws when `type` or `id` of a resource or a linkage is an object or an array; the error quotes no input. */
const assertResourceIdentity = ({ type, id }: Partial<TResourceIdObj>): void => {
    if (!checkIsScalar(type)) {
        throw new Error('Jsona can not deserialize, "type" of a resource must be a string');
    }

    if (!checkIsValidResourceId(id)) {
        throw new Error('Jsona can not deserialize, "id" of a resource must be a string or a number');
    }
};

/** Whether a linkage can reach this record at all. An invalid type or id is no error until something is built from the record. */
const checkIsReachable = (item: TJsonApiData | null | undefined): boolean =>
    Boolean(item) && checkIsScalar(item.type) && checkIsValidResourceId(item.id);

type TResourcesByKey = { [key: string]: TJsonApiData };

const createResourcesByKey = (items: unknown, createKey: (type: unknown, id: unknown) => string): TResourcesByKey => {
    const resources = createLookupObject<TJsonApiData>();
    for (const item of Array.isArray(items) ? items : []) {
        if (checkIsReachable(item)) resources[createKey(item.type, item.id)] = item;
    }
    return resources;
};

/** The keys of buildDataInObject and buildIncludedInObject, which applications' subclasses read and return. Two pairs may share one. */
const createPublicKey = (type: unknown, id: unknown): string => `${type}${id}`;

export class JsonDeserializer implements IJsonaDeserializer {

    protected pm: IJsonPropertiesMapper;
    protected dc: IDeserializeCache;
    protected body;
    protected dataInObject;
    protected preferNestedDataFromData = false;
    protected includedInObject;
    /** Independent of cache hits: track work per resource and memoize models with members before descent. */
    protected builtResources = new WeakMap<TJsonApiData, TBuiltResource>();
    /** Counted only when repeated models exceed the floor, which most bodies never do. */
    protected firstModelsToCount: TJsonApiData[] = [];
    protected firstModelsWork = 0;
    protected firstModelsCharacters = 0;
    protected repeatedModelsWork = 0;
    protected repeatedModelsWorkLimit?: number;
    /** Each meta object is serialized once, however many times its linkage is resolved. */
    protected metaKeys = new WeakMap<object, unknown>();
    /** The resource each link object leads to: a resource built again repeats its links, but not their lookups. */
    protected linkedData = new WeakMap<object, TJsonApiData>();
    /**
     * The model each link object gave when its resource was built again, for links to resources with attributes or relationships:
     * the deserializer keeps their models, so asking the cache again would give the same one.
     */
    protected linkedModels = new WeakMap<object, TJsonaModel>();
    /** Collision-free indexes, built only when two resources share a public key. */
    protected collisionFreeData?: TResourcesByKey;
    protected collisionFreeIncluded?: TResourcesByKey;

    constructor(propertiesMapper, deserializeCache, options) {
        this.setPropertiesMapper(propertiesMapper);
        this.setDeserializeCache(deserializeCache);

        if (!options) {
            return;
        }

        if (options.preferNestedDataFromData) {
            this.preferNestedDataFromData = true;
        }

        this.repeatedModelsWorkLimit = options.repeatedModelsWorkLimit;
    }

    setDeserializeCache(dc): void {
        this.dc = dc;
    }

    setPropertiesMapper(pm): void {
        this.pm = pm;
    }

    setJsonParsedObject(body: TJsonApiBody): void {
        this.body = body;
    }

    build(): TJsonaModel | Array<TJsonaModel> {
        const {data} = this.body;
        let stuff;

        if (Array.isArray(data)) {
            stuff = [];
            const collectionLength = data.length;

            for (let i = 0; i < collectionLength; i++) {
                if (data[i]) {
                    const model = this.buildModelByData(data[i]);

                    if (model) {
                        stuff.push(model);
                    }
                }
            }
        } else if (data) {
            stuff = this.buildModelByData(data);
        }

        return stuff;
    }

    /**
     * Calls itself through buildRelationsByData once per link of a chain. Work that ends before the next link is in methods of its own,
     * to keep both stack frames small: they decide how long a chain of linked resources can be.
     */
    buildModelByData(data: TJsonApiData, resourceIdObj?: TResourceIdObj): TJsonaModel {
        assertResourceIdentity(data);

        const existingModel = this.dc.getCachedModel(data, resourceIdObj) || this.getBuiltModel(data, resourceIdObj);

        if (existingModel) {
            return resourceIdObj ? this.addLinkedModel(resourceIdObj, data, existingModel) : existingModel;
        }

        // registers the model before its relationships are built: a relationship back to this resource finds it
        const model = this.createModel(data, resourceIdObj);

        if (model) {
            const identity = this.setMembers(model, data, resourceIdObj);
            const relationships: null | TJsonaRelationships = this.buildRelationsByData(data, model);

            if (relationships) {
                this.pm.setRelationships(model, relationships);
            }

            warnIfIdentityReplaced(model, identity, data);
        }

        return resourceIdObj ? this.addLinkedModel(resourceIdObj, data, model) : model;
    }

    /**
     * Preserve the default cache's separate primary slot for cacheable ids. For uncached ids a
     * back-edge without meta must still find the primary model. No JSON meta encodes as ''.
     */
    protected getLinkageMetaKey(data: TJsonApiData, resourceIdObj?: TResourceIdObj): unknown {
        if (!resourceIdObj && data.id) {
            return undefined;
        }

        return resourceIdObj?.meta ? this.getMetaKey(resourceIdObj.meta) : '';
    }

    protected getBuiltModel(data: TJsonApiData, resourceIdObj?: TResourceIdObj): TJsonaModel | undefined {
        const builtResource = this.builtResources.get(data);

        if (!builtResource?.firstModel) {
            return undefined;
        }

        const metaKey = this.getLinkageMetaKey(data, resourceIdObj);

        return builtResource.firstMetaKey === metaKey ? builtResource.firstModel : builtResource.otherModels?.get(metaKey);
    }

    protected addBuiltModel(builtResource: TBuiltResource, metaKey: unknown, model: TJsonaModel): void {
        if (!builtResource.firstModel) {
            builtResource.firstModel = model;
            builtResource.firstMetaKey = metaKey;
            return;
        }

        builtResource.otherModels ??= new Map();
        builtResource.otherModels.set(metaKey, model);
    }

    /** Counts the work, then creates an empty model and registers it in the cache and among the built ones. */
    protected createModel(data: TJsonApiData, resourceIdObj?: TResourceIdObj): TJsonaModel {
        const hasMembersToBuild = checkHasMembersToBuild(data);
        let builtResource = this.builtResources.get(data);

        // Meta-only models stay fresh per linkage, but camelizing them still makes a deep copy.
        if (hasMembersToBuild || (data.meta && readCaseConversion(this.pm).camelizeMeta)) {
            builtResource = builtResource ? this.countRepeatedModel(data, builtResource) : this.countFirstModel(data);
        }

        const model = this.pm.createModel(data.type);

        this.dc.handleModel(model, data, resourceIdObj);

        if (hasMembersToBuild) {
            this.addBuiltModel(builtResource, this.getLinkageMetaKey(data, resourceIdObj), model);
        }

        return model;
    }

    /** Sets everything but relationships. Returns getReplaceableIdentity as it was before the attributes. */
    protected setMembers(model: TJsonaModel, data: TJsonApiData, resourceIdObj?: TResourceIdObj): unknown[] | undefined {
        this.pm.setId(model, data.id);
        const identity = getReplaceableIdentity(model, data);

        if (data.attributes) {
            this.pm.setAttributes(model, data.attributes);
        }

        if (data.meta && this.pm.setMeta) {
            this.pm.setMeta(model, data.meta);
        }

        if (data.links && this.pm.setLinks) {
            this.pm.setLinks(model, data.links);
        }

        if (resourceIdObj?.meta) {
            this.pm.setResourceIdObjMeta(model, resourceIdObj.meta);
        }

        return identity;
    }

    protected getMetaKey = (meta: unknown): unknown => {
        if (typeof meta !== 'object' || meta === null) {
            return createMetaKey(meta);
        }

        let metaKey = this.metaKeys.get(meta);

        if (metaKey === undefined) {
            metaKey = createMetaKey(meta);
            this.metaKeys.set(meta, metaKey);
        }

        return metaKey;
    };

    protected countNewModel = (item: TResourceIdObj): number => (checkHasMembersToBuild(this.findLinkedData(item)) ? 0 : NEW_MODEL_WORK);

    protected countFirstModel(data: TJsonApiData): TBuiltResource {
        const builtResource: TBuiltResource = {};
        this.builtResources.set(data, builtResource);
        this.firstModelsToCount.push(data);
        return builtResource;
    }

    protected countRepeatedModel(data: TJsonApiData, builtResource: TBuiltResource): TBuiltResource {
        builtResource.work ??= countResource(data, this.pm, this.countNewModel);
        this.repeatedModelsWork += builtResource.work;

        // "not within", so that a limit that is NaN refuses instead of allowing everything
        if (!(this.repeatedModelsWork <= (this.repeatedModelsWorkLimit ?? this.getAllowedWork()))) {
            throw new Error('Jsona can not deserialize, repeated models exceed the work limit');
        }

        return builtResource;
    }

    protected getAllowedWork(): number {
        if (this.repeatedModelsWork > REPEATED_MODELS_WORK_FLOOR) {
            for (const data of this.firstModelsToCount) {
                this.firstModelsWork += countResource(data, this.pm);
                this.firstModelsCharacters += countCharacters(data);
            }
            this.firstModelsToCount = [];
        }

        const allowedByWork = REPEATED_MODELS_WORK_FACTOR * this.firstModelsWork;
        const allowedBySize = REPEATED_MODELS_WORK_SIZE_FACTOR * this.firstModelsCharacters;

        return Math.max(REPEATED_MODELS_WORK_FLOOR, Math.min(allowedByWork, allowedBySize));
    }

    buildRelationsByData(data: TJsonApiData, model: TJsonaModel): TJsonaRelationships | null {
        const { relationships } = data;

        if (!relationships) {
            return null;
        }

        const readyRelations = {};
        // a resource built for the first time, as most are, reads its links once: remembering them would only cost
        const isBuiltAgain = this.builtResources.get(data)?.work !== undefined;
        const names = Object.keys(relationships);

        // Indexed loops and few locals: this frame and buildModelByData's alternate once per link of a chain, so their size decides
        // how long a chain can be.
        for (let n = 0; n < names.length; n++) {
            const relation = relationships[names[n]];

            // own names only, never "__proto__": `readyRelations[k] = …` must add a relationship, not replace a prototype
            if (!relation || checkIsPrototypeSetterKey(names[n])) {
                continue;
            }

            if (Array.isArray(relation.data)) {
                const models = [];

                for (let i = 0; i < relation.data.length; i++) {
                    if (relation.data[i]) {
                        models.push(this.getLinkedModel(relation.data[i], isBuiltAgain) || this.buildModelByData(this.findLinkedData(relation.data[i], isBuiltAgain), relation.data[i]));
                    }
                }

                readyRelations[names[n]] = models;
            } else if (relation.data) {
                readyRelations[names[n]] = this.getLinkedModel(relation.data, isBuiltAgain) || this.buildModelByData(this.findLinkedData(relation.data, isBuiltAgain), relation.data);
            } else if (relation.data === null) {
                readyRelations[names[n]] = null;
            }

            this.setRelationshipExtras(model, names[n], relation);
        }

        return Object.keys(readyRelations).length ? readyRelations : null;
    }

    protected getLinkedModel(resourceIdObj: TResourceIdObj, isBuiltAgain: boolean): TJsonaModel | undefined {
        return isBuiltAgain && typeof resourceIdObj === 'object' ? this.linkedModels.get(resourceIdObj) : undefined;
    }

    /**
     * Remembers the model of a link that findLinkedData remembered, that is a link of a resource built again; only when the
     * deserializer keeps the models of the linked resource: a link to any other creates a model each time, as before.
     */
    protected addLinkedModel(resourceIdObj: TResourceIdObj, linkedData: TJsonApiData, model: TJsonaModel): TJsonaModel {
        if (typeof resourceIdObj === 'object' && this.linkedData.get(resourceIdObj) === linkedData && checkHasMembersToBuild(linkedData)) {
            this.linkedModels.set(resourceIdObj, model);
        }

        return model;
    }

    /** @param isRemembered keep the result for the next build of the same resource */
    protected findLinkedData(resourceIdObj: TResourceIdObj, isRemembered = true): TJsonApiData {
        assertResourceIdentity(resourceIdObj);
        const { id, type } = resourceIdObj;

        // a linkage that is a string or a number, which 1.14.0 read as a resource without type and id, is no WeakMap key
        if (typeof resourceIdObj !== 'object') {
            return this.buildDataFromIncludedOrData(id, type);
        }

        let data = this.linkedData.get(resourceIdObj);

        if (!data) {
            data = this.buildDataFromIncludedOrData(id, type);
            if (isRemembered) this.linkedData.set(resourceIdObj, data);
        }

        return data;
    }

    protected setRelationshipExtras(model: TJsonaModel, relationName: string, { links, meta }: Partial<TJsonApiRelation>): void {
        const { setRelationshipLinks, setRelationshipMeta } = this.pm;

        if (links && setRelationshipLinks) {
            setRelationshipLinks(model, relationName, links);
        }

        if (meta && setRelationshipMeta) {
            setRelationshipMeta(model, relationName, meta);
        }
    }

    buildDataFromIncludedOrData(id: string | number, type: string): TJsonApiData {
        // one string for both maps: it is hashed once
        const publicKey = createPublicKey(type, id);
        const found = this.preferNestedDataFromData
            ? this.findInData(publicKey, type, id) || this.findInIncluded(publicKey, type, id)
            : this.findInIncluded(publicKey, type, id) || this.findInData(publicKey, type, id);

        return found || { id: id, type: type };
    }

    /** Resources of `data` by type + id. When two share a key, the last one is here; buildDataFromIncludedOrData finds both. */
    buildDataInObject(): { [key: string]: TJsonApiData } {
        this.dataInObject ??= createResourcesByKey(this.getDataItems(), createPublicKey);

        return this.dataInObject;
    }

    /** Resources of `included` by type + id, as buildDataInObject. */
    buildIncludedInObject(): { [key: string]: TJsonApiData } {
        this.includedInObject ??= createResourcesByKey(this.body.included, createPublicKey);

        return this.includedInObject;
    }

    protected getDataItems(): TJsonApiData[] {
        const { data } = this.body;

        return Array.isArray(data) ? data : [data];
    }

    protected getCollisionFreeData = (): TResourcesByKey =>
        this.collisionFreeData ??= createResourcesByKey(this.getDataItems(), createResourceKey);

    protected getCollisionFreeIncluded = (): TResourcesByKey =>
        this.collisionFreeIncluded ??= createResourcesByKey(this.body.included, createResourceKey);

    protected findInData(publicKey: string, type: string, id: string | number): TJsonApiData | undefined {
        return this.findResource(this.buildDataInObject(), publicKey, type, id, this.getCollisionFreeData);
    }

    protected findInIncluded(publicKey: string, type: string, id: string | number): TJsonApiData | undefined {
        return this.findResource(this.buildIncludedInObject(), publicKey, type, id, this.getCollisionFreeIncluded);
    }

    /**
     * The public map answers first, as a subclass may have built it. Its key can belong to another resource ("item" + "11" and
     * "item1" + "1"): then only the collision-free index knows whether the right one is in the body.
     */
    protected findResource(
        publicMap: TResourcesByKey,
        publicKey: string,
        type: string,
        id: string | number,
        getCollisionFreeMap: () => TResourcesByKey,
    ): TJsonApiData | undefined {
        // a map without a prototype, as createResourcesByKey makes them, has nothing to inherit: one lookup instead of two
        const candidate = Object.getPrototypeOf(publicMap) === null ? publicMap[publicKey] : getOwnProperty<TJsonApiData>(publicMap, publicKey);

        if (!candidate || (candidate.type === type && candidate.id === id)) {
            return candidate;
        }

        const resourceKey = createResourceKey(type, id);

        if (checkIsReachable(candidate) && createResourceKey(candidate.type, candidate.id) === resourceKey) {
            return candidate;
        }

        return getCollisionFreeMap()[resourceKey];
    }

}

export default JsonDeserializer;
