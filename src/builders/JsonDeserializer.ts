import {
    IJsonPropertiesMapper,
    TJsonaModel,
    TJsonaRelationships,
    TJsonApiBody,
    TJsonApiData,
    IJsonaDeserializer,
    IDeserializeCache,
    TResourceIdObj,
    SwitchCaseJsonMapperOptionsType,
} from '../JsonaTypes.js';
import {
    checkIsPrototypeSetterKey,
    checkIsRecord,
    checkIsReservedMemberName,
    checkIsValidResourceId,
    checkIsValidResourceType,
    createLookupObject,
    createResourceKey,
    getModelIdentity,
    isPlainObject,
    warnIfIdentityReplaced,
} from '../utils.js';
import { jsonStringify } from '../cache.js';

/**
 * Repeated models may copy fields, convert nested values and resolve linkages. Allow the larger
 * of the floor and the factor times the work of all first models. m linkages with distinct meta
 * to one resource of width w would otherwise cost m × w, quadratic in the body: a few hundred KB exhaust the memory.
 */
const REPEATED_MODELS_WORK_FLOOR = 1000000;
const REPEATED_MODELS_WORK_FACTOR = 10;

/** A resource object already built at least once: its models by the meta of the linkage that reached it, and what one model costs. */
type TBuiltResource = {
    work: number;
    modelsByLinkageMeta: Map<string | undefined, TJsonaModel>;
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

/** Match SwitchCase's traversal: strings are passed through, but property names are scanned and converted. */
const countConversion = (value: unknown): number => {
    let work = 1;
    if (Array.isArray(value)) {
        for (const item of value) work += countConversion(item);
    } else if (isPlainObject(value)) {
        for (const key of Object.keys(value)) {
            work += key.length + countConversion(value[key]);
        }
    }
    return work;
};

/** Each repeated parent also repeats its children's lookups, even on cache hits. */
const countResourceWork = (data: TJsonApiData, mapper: IJsonPropertiesMapper): number => {
    const conversion = readCaseConversion(mapper);
    let work = 1;
    if (data.attributes) {
        work += conversion.camelizeAttributes ? countConversion(data.attributes) : Object.keys(data.attributes).length;
    }
    if (data.meta && conversion.camelizeMeta) work += countConversion(data.meta);
    if (data.relationships) {
        for (const name of Object.keys(data.relationships)) {
            work += 1 + (conversion.camelizeRelationships ? name.length : 0);
            const relation = data.relationships[name];
            if (relation == null || checkIsPrototypeSetterKey(name)) continue;
            // 1.14.0 and 1.14.4 ignored such a value under a reserved name; an API that sends one keeps working.
            if (!checkIsRecord(relation) && checkIsReservedMemberName(name)) continue;
            if (!checkIsRecord(relation)) throw new Error('Jsona can not deserialize, a relationship is not an object');
            const linkage = relation.data;
            if (Array.isArray(linkage)) work += linkage.length;
            for (const item of Array.isArray(linkage) ? linkage : [linkage]) {
                if (item == null) continue;
                assertResourceShape(item);
                work += item.type.length + (typeof item.id === 'string' ? item.id.length : 0);
                if (item.meta) work += jsonStringify(item.meta).length;
            }
        }
    }

    return work;
};

/** Throws unless the value is a resource object or a resource identifier object with a valid `type` and `id`; the error names no input. */
const assertResourceShape = (value: unknown): void => {
    if (!checkIsRecord(value)) {
        throw new Error('Jsona can not deserialize, a resource or a resource linkage is not an object');
    }

    const { type, id } = value as TResourceIdObj;

    if (!checkIsValidResourceType(type)) {
        throw new Error('Jsona can not deserialize, "type" of a resource must be a non-empty string');
    }

    if (!checkIsValidResourceId(id)) {
        throw new Error('Jsona can not deserialize, "id" of a resource must be a string or a number');
    }
    for (const name of ['attributes', 'relationships', 'meta']) {
        if (value[name] !== undefined && !checkIsRecord(value[name])) {
            throw new Error(`Jsona can not deserialize, "${name}" must be an object`);
        }
    }
};

export class JsonDeserializer implements IJsonaDeserializer {

    protected pm: IJsonPropertiesMapper;
    protected dc: IDeserializeCache;
    protected body;
    protected dataInObject;
    protected preferNestedDataFromData = false;
    protected includedInObject;
    /** Independent of cache hits: track work per resource and memoize models with members before descent. */
    protected builtResources = new WeakMap<TJsonApiData, TBuiltResource>();
    protected firstModelsWork = 0;
    protected repeatedModelsWork = 0;

    constructor(propertiesMapper, deserializeCache, options) {
        this.setPropertiesMapper(propertiesMapper);
        this.setDeserializeCache(deserializeCache);

        if (!options) {
            return;
        }

        if (options.preferNestedDataFromData) {
            this.preferNestedDataFromData = true;
        }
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

        // Validate even unreferenced included records before any model can be returned.
        this.buildIncludedInObject();
        if (Array.isArray(data)) {
            stuff = [];
            const collectionLength = data.length;

            for (let i = 0; i < collectionLength; i++) {
                if (data[i] != null) {
                    const model = this.buildModelByData(data[i]);

                    if (model) {
                        stuff.push(model);
                    }
                }
            }
        } else if (data != null) {
            stuff = this.buildModelByData(data);
        }

        return stuff;
    }

    buildModelByData(data: TJsonApiData, resourceIdObj?: TResourceIdObj): TJsonaModel {
        assertResourceShape(data);

        const cachedModel = this.dc.getCachedModel(data, resourceIdObj);

        if (cachedModel) {
            return cachedModel;
        }

        // Preserve the default cache's separate primary slot for cacheable ids. For uncached ids a
        // back-edge without meta must still find the primary model. No JSON meta encodes as ''.
        const hasMembersToBuild = Boolean(data.attributes || data.relationships);
        const linkageMetaKey = !resourceIdObj && data.id ? undefined : resourceIdObj?.meta ? jsonStringify(resourceIdObj.meta) : '';
        let builtResource = this.builtResources.get(data);
        const builtModel = builtResource?.modelsByLinkageMeta.get(linkageMetaKey);

        if (builtModel) {
            return builtModel;
        }

        // Meta-only models stay fresh per linkage, but camelizing them still makes a deep copy.
        if (hasMembersToBuild || (data.meta && readCaseConversion(this.pm).camelizeMeta)) {
            builtResource = builtResource ? this.countRepeatedModel(builtResource) : this.countFirstModel(data);
        }

        const model = this.pm.createModel(data.type);

        // both should be done before this.pm.setRelationships(model, relationships): a relationship back to this resource finds it
        this.dc.handleModel(model, data, resourceIdObj);
        if (hasMembersToBuild) builtResource.modelsByLinkageMeta.set(linkageMetaKey, model);

        if (model) {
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

            const relationships: null | TJsonaRelationships = this.buildRelationsByData(data, model);

            if (relationships) {
                this.pm.setRelationships(model, relationships);
            }

            warnIfIdentityReplaced(model, identity, data);
        }

        return model;
    }

    protected countFirstModel(data: TJsonApiData): TBuiltResource {
        const builtResource: TBuiltResource = { work: countResourceWork(data, this.pm), modelsByLinkageMeta: new Map() };
        this.builtResources.set(data, builtResource);
        this.firstModelsWork += builtResource.work;
        return builtResource;
    }

    protected countRepeatedModel(builtResource: TBuiltResource): TBuiltResource {
        this.repeatedModelsWork += builtResource.work;
        const allowedWork = Math.max(REPEATED_MODELS_WORK_FLOOR, REPEATED_MODELS_WORK_FACTOR * this.firstModelsWork);

        if (this.repeatedModelsWork > allowedWork) {
            throw new Error('Jsona can not deserialize, repeated models exceed the work limit');
        }

        return builtResource;
    }

    buildRelationsByData(data: TJsonApiData, model: TJsonaModel): TJsonaRelationships | null {
        const readyRelations = {};

        if (data.relationships) {
            // Own names only, never "__proto__": `readyRelations[k] = …` must add a relationship, not replace a prototype.
            const relationNames = Object.keys(data.relationships).filter((k) => !checkIsPrototypeSetterKey(k));

            for (const k of relationNames) {
                const relation = data.relationships[k];

                if (!relation) {
                    continue;
                }

                if (Array.isArray(relation.data)) {
                    readyRelations[k] = [];

                    const relationDataLength = relation.data.length;
                    let resourceIdObj;

                    for (let i = 0; i < relationDataLength; i++) {
                        resourceIdObj = relation.data[i];

                        if (resourceIdObj == null) {
                            continue;
                        }

                        assertResourceShape(resourceIdObj);

                        let dataItem = this.buildDataFromIncludedOrData(
                            resourceIdObj.id,
                            resourceIdObj.type
                        );
                        readyRelations[k].push(
                            this.buildModelByData(dataItem, resourceIdObj)
                        );
                    }
                } else if (relation.data != null) {
                    assertResourceShape(relation.data);
                    let dataItem = this.buildDataFromIncludedOrData(relation.data.id, relation.data.type);
                    readyRelations[k] = this.buildModelByData(dataItem, relation.data);
                } else if (relation.data === null) {
                    readyRelations[k] = null;
                }

                if (relation.links) {
                    const {setRelationshipLinks} = this.pm;
                    if (setRelationshipLinks) {
                        setRelationshipLinks(model, k, relation.links);
                    }
                }

                if (relation.meta) {
                    const {setRelationshipMeta} = this.pm;
                    if (setRelationshipMeta) {
                        setRelationshipMeta(model, k, relation.meta);
                    }
                }
            }
        }

        if (Object.keys(readyRelations).length) {
            return <TJsonaRelationships> readyRelations;
        }

        return null;
    }

    buildDataFromIncludedOrData(id: string | number, type: string): TJsonApiData {

        if (this.preferNestedDataFromData) {
            const dataObject = this.buildDataInObject();
            const dataItemFromData = dataObject[createResourceKey(type, id)];

            if (dataItemFromData) {
                return dataItemFromData;
            }
        }

        const includedObject = this.buildIncludedInObject();
        const dataItemFromIncluded = includedObject[createResourceKey(type, id)];

        if (dataItemFromIncluded) {
            return dataItemFromIncluded;
        }

        if (!this.preferNestedDataFromData) {
            const dataObject = this.buildDataInObject();
            const dataItemFromData = dataObject[createResourceKey(type, id)];

            if (dataItemFromData) {
                return dataItemFromData;
            }
        }

        return { id: id, type: type };
    }

    buildDataInObject(): { [key: string]: TJsonApiData } {
        if (!this.dataInObject) {
            // Keyed by type and id from the input: no prototype, so no key resolves to an inherited member.
            this.dataInObject = createLookupObject<TJsonApiData>();

            const { data } = this.body;
            const items = Array.isArray(data) ? data : [data];

            for (const item of items) {
                if (item != null) {
                    assertResourceShape(item);
                    this.dataInObject[createResourceKey(item.type, item.id)] = item;
                }
            }
        }

        return this.dataInObject;
    }

    buildIncludedInObject(): { [key: string]: TJsonApiData } {
        if (!this.includedInObject) {
            this.includedInObject = createLookupObject<TJsonApiData>();

            const { included } = this.body;

            if (included != null && !Array.isArray(included)) {
                throw new Error('Jsona can not deserialize, "included" must be an array');
            }
            if (Array.isArray(included)) {
                for (const item of included) {
                    if (item != null) {
                        assertResourceShape(item);
                        this.includedInObject[createResourceKey(item.type, item.id)] = item;
                    }
                }
            }
        }

        return this.includedInObject;
    }

}

export default JsonDeserializer;
