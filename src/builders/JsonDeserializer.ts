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
    checkIsPrototypeSetterKey,
    checkIsScalar,
    checkIsValidResourceId,
    createLookupObject,
    createMetaKey,
    createResourceKey,
    getModelIdentity,
    getOwnProperty,
    isPlainObject,
    warnIfIdentityReplaced,
} from '../utils.js';

/**
 * Repeated models may copy fields, convert nested values and resolve linkages. m linkages with distinct meta to one resource of
 * width w cost m × w, quadratic in the body: a few hundred KB could block a server for seconds or exhaust its memory. So their work may
 * not exceed the larger of the floor and the factor times the work of all first models. A unit is about 0.3 µs, a link to a model
 * already built; a link that creates a model each time costs NEW_MODEL_WORK units, measured at about ten times as much.
 * - The floor, about half a second, allows one group of 1370 members, each linking it with its own meta, whatever else the body holds.
 * - The factor bounds how many times, on average, a resource is built again: 800 users in 8 groups need 280.
 * TDeserializeOptions.repeatedModelsWorkLimit replaces both.
 */
const REPEATED_MODELS_WORK_FLOOR = 1900000;
const REPEATED_MODELS_WORK_FACTOR = 300;
const NEW_MODEL_WORK = 12;

/**
 * Resolving a linkage or converting a field name costs about the same as copying a field, until its strings are long: a unit more per
 * this many characters.
 */
const CHARACTERS_PER_WORK_UNIT = 64;

/** What a string costs beyond its first unit. */
const countLongString = (value: unknown): number => (typeof value === 'string' ? Math.floor(value.length / CHARACTERS_PER_WORK_UNIT) : 0);

/** A resource object already built at least once: its models by the meta of the linkage that reached it, and what one model costs. */
type TBuiltResource = {
    /** Counted when the resource is built a second time: most never are. */
    work?: number;
    modelsByLinkageMeta: Map<unknown, TJsonaModel>;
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
 * Match SwitchCase's traversal: strings are passed through, but property names are converted. The mapper remembers the names it has
 * converted, so a name costs like a copied field, plus its length when it is long.
 */
const countConversion = (value: unknown): number => {
    let work = 1;
    if (Array.isArray(value)) {
        for (const item of value) work += countConversion(item);
    } else if (isPlainObject(value)) {
        for (const key of Object.keys(value)) {
            work += countLongString(key) + countConversion(value[key]);
        }
    }
    return work;
};

/** Whether the deserializer keeps the models of a resource, so that a link to it costs a lookup, not a new model. */
const checkHasMembersToBuild = (data: TJsonApiData): boolean => Boolean(data.attributes || data.relationships);

/**
 * The work of building one more model of a resource. Each repeated parent also repeats its children's lookups, even on cache hits.
 * `countNewModels`: a link to a resource with neither attributes nor relationships creates a model each time, which costs more.
 */
const countResource = (data: TJsonApiData, mapper: IJsonPropertiesMapper, countNewModels?: (item: TResourceIdObj) => number): number => {
    const conversion = readCaseConversion(mapper);
    const { attributes, relationships, meta } = data;
    let common = 1;
    if (attributes) {
        const isConverted = conversion.camelizeAttributes && typeof attributes === 'object';
        common += isConverted ? countConversion(attributes) : Object.keys(attributes).length;
    }
    if (meta && conversion.camelizeMeta) common += countConversion(meta);
    for (const name of Object.keys(relationships || {})) {
        common += 1 + (conversion.camelizeRelationships ? countLongString(name) : 0);
        const linkage: unknown = relationships[name]?.data;
        if (Array.isArray(linkage)) common += linkage.length;
        for (const item of Array.isArray(linkage) ? linkage : [linkage]) {
            if (item) {
                common += Math.floor((String(item.type ?? '').length + String(item.id ?? '').length) / CHARACTERS_PER_WORK_UNIT);
                common += countNewModels ? countNewModels(item) : 0;
            }
        }
    }

    return common;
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
            return existingModel;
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

        return model;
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
        return this.builtResources.get(data)?.modelsByLinkageMeta.get(this.getLinkageMetaKey(data, resourceIdObj));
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
            builtResource.modelsByLinkageMeta.set(this.getLinkageMetaKey(data, resourceIdObj), model);
        }

        return model;
    }

    /** Sets everything but relationships. Returns the model's identity as it was before the attributes. */
    protected setMembers(model: TJsonaModel, data: TJsonApiData, resourceIdObj?: TResourceIdObj): unknown[] {
        this.pm.setId(model, data.id);
        const identity = getModelIdentity(model);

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
        const builtResource: TBuiltResource = { modelsByLinkageMeta: new Map() };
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
            }
            this.firstModelsToCount = [];
        }

        return Math.max(REPEATED_MODELS_WORK_FLOOR, REPEATED_MODELS_WORK_FACTOR * this.firstModelsWork);
    }

    buildRelationsByData(data: TJsonApiData, model: TJsonaModel): TJsonaRelationships | null {
        const readyRelations = {};
        // a resource built for the first time, as most are, reads its links once: remembering them would only cost
        const isBuiltAgain = this.builtResources.get(data)?.work !== undefined;

        // Own names only, never "__proto__": `readyRelations[k] = …` must add a relationship, not replace a prototype.
        for (const k of Object.keys(data.relationships || {})) {
            const relation = data.relationships[k];

            if (!relation || checkIsPrototypeSetterKey(k)) {
                continue;
            }

            const linkage = relation.data;
            const isList = Array.isArray(linkage);

            if (linkage) {
                const items = Array.isArray(linkage) ? linkage : [linkage];
                const models = [];

                // inline, not in a method of its own: each frame of this recursion shortens the longest chain of links
                for (let i = 0; i < items.length; i++) {
                    const item = items[i];

                    if (!item) {
                        continue;
                    }

                    let linkedModel = isBuiltAgain ? this.getLinkedModel(item) : undefined;

                    if (!linkedModel) {
                        const linkedData = this.findLinkedData(item, isBuiltAgain);
                        linkedModel = this.buildModelByData(linkedData, item);

                        if (isBuiltAgain) {
                            this.addLinkedModel(item, linkedData, linkedModel);
                        }
                    }

                    models.push(linkedModel);
                }

                readyRelations[k] = isList ? models : models[0];
            } else if (linkage === null) {
                readyRelations[k] = null;
            }

            this.setRelationshipExtras(model, k, relation);
        }

        return Object.keys(readyRelations).length ? readyRelations : null;
    }

    protected getLinkedModel(resourceIdObj: TResourceIdObj): TJsonaModel | undefined {
        return typeof resourceIdObj === 'object' ? this.linkedModels.get(resourceIdObj) : undefined;
    }

    /** Kept only for a resource whose models the deserializer keeps: a link to any other creates a model each time, as before. */
    protected addLinkedModel(resourceIdObj: TResourceIdObj, linkedData: TJsonApiData, model: TJsonaModel): void {
        if (typeof resourceIdObj === 'object' && checkHasMembersToBuild(linkedData)) {
            this.linkedModels.set(resourceIdObj, model);
        }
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
        const found = this.preferNestedDataFromData
            ? this.findInData(type, id) || this.findInIncluded(type, id)
            : this.findInIncluded(type, id) || this.findInData(type, id);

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

    protected findInData(type: string, id: string | number): TJsonApiData | undefined {
        return this.findResource(this.buildDataInObject(), type, id, () =>
            this.collisionFreeData ??= createResourcesByKey(this.getDataItems(), createResourceKey));
    }

    protected findInIncluded(type: string, id: string | number): TJsonApiData | undefined {
        return this.findResource(this.buildIncludedInObject(), type, id, () =>
            this.collisionFreeIncluded ??= createResourcesByKey(this.body.included, createResourceKey));
    }

    /**
     * The public map answers first, as a subclass may have built it. Its key can belong to another resource ("item" + "11" and
     * "item1" + "1"): then only the collision-free index knows whether the right one is in the body.
     */
    protected findResource(
        publicMap: TResourcesByKey,
        type: string,
        id: string | number,
        getCollisionFreeMap: () => TResourcesByKey,
    ): TJsonApiData | undefined {
        const candidate = getOwnProperty<TJsonApiData>(publicMap, createPublicKey(type, id));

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
