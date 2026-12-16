import {
    IJsonPropertiesMapper,
    TJsonaModel,
    TJsonaRelationships,
    TJsonApiBody,
    TJsonApiData,
    IJsonaDeserializer,
    IDeserializeCache,
    TResourceIdObj,
} from '../JsonaTypes';
import {
    checkIsPrototypeSetterKey,
    checkIsReservedMemberName,
    checkIsValidResourceId,
    checkIsValidResourceType,
    createLookupObject,
    createResourceKey,
    omitReservedMembers,
} from '../utils';
import { jsonStringify } from '../cache';

/**
 * A resource object linked with different meta gets a model per meta. Those repeated models are allowed this much work (attributes
 * and linkages they copy): the larger of the floor and the factor times the work of all first models. m linkages with distinct meta
 * to one resource of width w would otherwise cost m × w, quadratic in the body: a few hundred KB exhaust the memory.
 */
const REPEATED_MODELS_WORK_FLOOR = 1000000;
const REPEATED_MODELS_WORK_FACTOR = 10;

/** A resource object already built at least once: its models by the meta of the linkage that reached it, and what one model costs. */
type TBuiltResource = {
    work: number;
    modelsByLinkageMeta: Map<string, TJsonaModel>;
};

/** The attributes and linkages a model of this resource object copies, plus one for the model itself. */
const countResourceWork = (data: TJsonApiData): number => {
    let work = 1;

    if (data.attributes && typeof data.attributes === 'object') {
        work += Object.keys(data.attributes).length;
    }

    if (data.relationships && typeof data.relationships === 'object') {
        for (const name of Object.keys(data.relationships)) {
            const linkage = data.relationships[name]?.data;
            work += Array.isArray(linkage) ? linkage.length : 1;
        }
    }

    return work;
};

/** A non-null object that is not an array: the only shape a resource object or a resource identifier object may have. */
const checkIsObject = (value: unknown): boolean => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Throws unless the value is a resource object or a resource identifier object with a valid `type` and `id`; the error names no input. */
const assertResourceShape = (value: unknown): void => {
    if (!checkIsObject(value)) {
        throw new Error('Jsona can not deserialize, a resource or a resource linkage is not an object');
    }

    const { type, id } = value as TResourceIdObj;

    if (!checkIsValidResourceType(type)) {
        throw new Error('Jsona can not deserialize, "type" of a resource must be a non-empty string');
    }

    if (!checkIsValidResourceId(id)) {
        throw new Error('Jsona can not deserialize, "id" of a resource must be a string or a number');
    }
};

export class JsonDeserializer implements IJsonaDeserializer {

    protected pm: IJsonPropertiesMapper;
    protected dc: IDeserializeCache;
    protected body;
    protected dataInObject;
    protected preferNestedDataFromData = false;
    protected includedInObject;
    /**
     * Built resource objects by the object itself, whatever the cache keys them by (it skips those without `id`). One model per
     * linkage meta: two linkages to the same resource reuse its model, and a resource that links itself gets its own model back.
     */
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

    buildModelByData(data: TJsonApiData, resourceIdObj?: TResourceIdObj): TJsonaModel {
        assertResourceShape(data);

        const cachedModel = this.dc.getCachedModel(data, resourceIdObj);

        if (cachedModel) {
            return cachedModel;
        }

        // A resource without attributes and relationships builds nothing below it, so a fresh model per linkage costs nothing.
        const hasMembersToBuild = Boolean(data.attributes || data.relationships);
        const linkageMetaKey = resourceIdObj?.meta ? jsonStringify(resourceIdObj.meta) : '';
        let builtResource = hasMembersToBuild ? this.builtResources.get(data) : undefined;
        const builtModel = builtResource?.modelsByLinkageMeta.get(linkageMetaKey);

        if (builtModel) {
            return builtModel;
        }

        if (hasMembersToBuild) {
            builtResource = builtResource ? this.countRepeatedModel(builtResource) : this.countFirstModel(data);
        }

        const model = this.pm.createModel(data.type);

        // both should be done before this.pm.setRelationships(model, relationships): a relationship back to this resource finds it
        this.dc.handleModel(model, data, resourceIdObj);
        builtResource?.modelsByLinkageMeta.set(linkageMetaKey, model);

        if (model) {
            this.pm.setId(model, data.id);

            if (data.attributes) {
                this.pm.setAttributes(model, omitReservedMembers(data.attributes));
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
        }

        return model;
    }

    protected countFirstModel(data: TJsonApiData): TBuiltResource {
        const builtResource: TBuiltResource = { work: countResourceWork(data), modelsByLinkageMeta: new Map() };
        this.builtResources.set(data, builtResource);
        this.firstModelsWork += builtResource.work;
        return builtResource;
    }

    protected countRepeatedModel(builtResource: TBuiltResource): TBuiltResource {
        this.repeatedModelsWork += builtResource.work;
        const allowedWork = Math.max(REPEATED_MODELS_WORK_FLOOR, REPEATED_MODELS_WORK_FACTOR * this.firstModelsWork);

        if (this.repeatedModelsWork > allowedWork) {
            throw new Error('Jsona can not deserialize, the body links the same resources with too many different meta');
        }

        return builtResource;
    }

    buildRelationsByData(data: TJsonApiData, model: TJsonaModel): TJsonaRelationships | null {
        const readyRelations = {};

        if (data.relationships) {
            // Own names only, never "__proto__": `readyRelations[k] = …` must add a relationship, not replace a prototype. Never
            // `type` or `id` either: a relationship of that name would replace the model's own.
            const relationNames = Object.keys(data.relationships).filter((k) => !checkIsPrototypeSetterKey(k) && !checkIsReservedMemberName(k));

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

                        if (!resourceIdObj) {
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
                } else if (relation.data) {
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
                if (checkIsObject(item)) {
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

            if (Array.isArray(included)) {
                for (const item of included) {
                    if (checkIsObject(item)) {
                        this.includedInObject[createResourceKey(item.type, item.id)] = item;
                    }
                }
            }
        }

        return this.includedInObject;
    }

}

export default JsonDeserializer;