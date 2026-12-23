import {
    IModelPropertiesMapper,
    IJsonPropertiesMapper,
    JsonPropertiesMapperOptionsType,
    ModelPropertiesMapperOptionsType,
    TAnyKeyValueObject,
    TJsonaModel,
    TJsonaRelationships, TJsonaRelationshipBuild, TJsonApiLinks, TResourceIdObj
} from './JsonaTypes.js';
import {
    TFieldsRemapSection,
    TNormalizedFieldsRemap,
    checkIsPrototypeSetterKey,
    checkIsRecord,
    checkIsSafeKey,
    getModelProperty,
    isPlainObject,
    normalizeFieldsRemap,
} from './utils.js';

export const RELATIONSHIP_NAMES_PROP = 'relationshipNames';
/** Where a model keeps the attributes that may not be its own properties, by their names in the body. */
export const NON_STANDARD_ATTRIBUTES_PROP = 'nonStandardAttributes';
/** Where a model keeps the relationships that may not be its own properties, by their names in the body. */
export const NON_STANDARD_RELATIONSHIPS_PROP = 'nonStandardRelationships';

/**
 * Model property names that the built-in mappers write themselves. An attribute or relationship with such a model name goes to
 * nonStandardAttributes / nonStandardRelationships, and none of them is serialized as an attribute.
 */
const RESERVED_MODEL_PROPS: readonly string[] = [
    'type', 'id', RELATIONSHIP_NAMES_PROP, NON_STANDARD_ATTRIBUTES_PROP, NON_STANDARD_RELATIONSHIPS_PROP, 'meta', 'links', 'resourceIdObjMeta',
];
const reservedModelProps = new Set(RESERVED_MODEL_PROPS);

/** Copies the entries of a non-standard container that `members` does not have yet: a field of the model itself wins. */
const addNonStandardMembers = (members: TAnyKeyValueObject, container: unknown): void => {
    if (!checkIsRecord(container)) {
        return;
    }
    for (const name of Object.keys(container)) {
        if (!checkIsSafeKey(name) || Object.prototype.hasOwnProperty.call(members, name)) {
            continue;
        }
        // read once: a lazy relationship is built here
        const value = container[name];
        if (value !== undefined) {
            members[name] = value;
        }
    }
};

/**
 * The JSON name of a model field that fieldsRemap did not rename. Usually the converted one, but when another field of the resource has
 * that name (one kept aside, or one fieldsRemap renames), this field goes out under its model name: its own name in the body is not known.
 */
const getPlainJsonName = (modelName: string, convertedName: string, container: unknown, remapSection?: TFieldsRemapSection): string => {
    if (convertedName === modelName) {
        return modelName;
    }
    const isNameOfAnotherField = remapSection?.toModel[convertedName] !== undefined
        || (checkIsRecord(container) && Object.prototype.hasOwnProperty.call(container, convertedName));
    return isNameOfAnotherField ? modelName : convertedName;
};

export class ModelPropertiesMapper implements IModelPropertiesMapper {

    protected fieldsRemap?: TNormalizedFieldsRemap;

    constructor(options?: ModelPropertiesMapperOptionsType) {
        this.fieldsRemap = normalizeFieldsRemap(options?.fieldsRemap, RESERVED_MODEL_PROPS);
    }

    getId(model: TJsonaModel) {
        return model.id;
    }

    getType(model: TJsonaModel) {
        return model.type;
    }

    /** The JSON name of an attribute that fieldsRemap does not name. */
    protected toWireAttributeName(modelName: string): string {
        return modelName;
    }

    /** The JSON value of an attribute of the model itself, remapped or not; never of a nonStandardAttributes entry. */
    protected toWireAttributeValue(value: unknown): unknown {
        return value;
    }

    /** The JSON name of a relationship that fieldsRemap does not name. */
    protected toWireRelationshipName(modelName: string): string {
        return modelName;
    }

    getAttributes(model: TJsonaModel) {
        let relationshipNames: unknown[] = [];

        if (Array.isArray(model[RELATIONSHIP_NAMES_PROP])) {

            relationshipNames = model[RELATIONSHIP_NAMES_PROP];

        } else if (model[RELATIONSHIP_NAMES_PROP]) {
            // its value is never logged: it may be anything, personal data included
            console.warn(
                `Can't getAttributes correctly, '${RELATIONSHIP_NAMES_PROP}' property of ${model.type}-${model.id} model
                isn't array of relationship names`
            );
        }

        const fieldsRemap = this.fieldsRemap?.attributes;
        const nonStandardAttributes = getModelProperty(model, NON_STANDARD_ATTRIBUTES_PROP);
        const attributes = {};
        Object.keys(model).forEach((attrName) => {
            if (reservedModelProps.has(attrName) || checkIsPrototypeSetterKey(attrName) || relationshipNames.indexOf(attrName) !== -1) {
                return;
            }
            const jsonName = fieldsRemap?.toJson[attrName]
                ?? getPlainJsonName(attrName, this.toWireAttributeName(attrName), nonStandardAttributes, fieldsRemap);
            if (!checkIsPrototypeSetterKey(jsonName)) {
                attributes[jsonName] = this.toWireAttributeValue(model[attrName]);
            }
        });

        addNonStandardMembers(attributes, nonStandardAttributes);

        return attributes;
    }

    getRelationships(model: TJsonaModel) {
        const storedNames = model[RELATIONSHIP_NAMES_PROP];
        let relationshipNames: unknown[] = [];

        if (Array.isArray(storedNames)) {
            relationshipNames = storedNames;
        } else if (storedNames) {
            console.warn(
                `Can't getRelationships correctly,
                '${RELATIONSHIP_NAMES_PROP}' property of ${model.type}-${model.id} model
                isn't array of relationship names`
            );
        }

        // Names from the model, which may come from input: strings only, never "__proto__", and read from the model itself or its
        // class (own lazy getters, explicit nulls, class accessors), never from Object.prototype.
        const fieldsRemap = this.fieldsRemap?.relationships;
        const nonStandardRelationships = getModelProperty(model, NON_STANDARD_RELATIONSHIPS_PROP);
        const relationships: TJsonaRelationships = {};
        relationshipNames.forEach((relationName) => {
            if (!checkIsSafeKey(relationName)) {
                return;
            }
            const relation = getModelProperty(model, relationName);
            if (relation === undefined) {
                return;
            }
            const jsonName = fieldsRemap?.toJson[relationName]
                ?? getPlainJsonName(relationName, this.toWireRelationshipName(relationName), nonStandardRelationships, fieldsRemap);
            if (checkIsSafeKey(jsonName)) {
                relationships[jsonName] = relation as TJsonaRelationships[string];
            }
        });

        addNonStandardMembers(relationships, nonStandardRelationships);

        // as before: a model without relationship names has no relationships
        if (!relationshipNames.length && !Object.keys(relationships).length) {
            return;
        }

        return relationships;
    }
}

export function defineRelationGetter(
    model,
    relationName,
    buildRelation: TJsonaRelationshipBuild
) {
    Object.defineProperty(
        model,
        relationName,
        {
            enumerable: true,
            configurable: true,
            set: (value) => {
                delete model[relationName];
                model[relationName] = value;
            },
            get: () => {
                delete model[relationName];
                return model[relationName] = buildRelation();
            },
        },
    );
}

/** Sets a relationship on a model or a container: a function becomes a lazy getter. */
const setRelation = (target: TJsonaModel, name: string, relation: TJsonaRelationships[string]): void => {
    if (typeof relation === 'function') {
        defineRelationGetter(target, name, relation);
    } else {
        target[name] = relation;
    }
};

export class JsonPropertiesMapper implements IJsonPropertiesMapper {

    protected fieldsRemap?: TNormalizedFieldsRemap;
    /**
     * The model names each model's attributes took, only where the model may have other fields, which a relationship may replace: a
     * createModel may initialise some and a links or meta hook may write some (see checkIsRememberingNames). The built-in methods
     * write nothing of the kind, so their models are read instead: a set per model takes about as much memory as the model itself.
     */
    protected attributeNamesByModel = new WeakMap<TJsonaModel, Set<string>>();

    constructor(options?: JsonPropertiesMapperOptionsType) {
        this.fieldsRemap = normalizeFieldsRemap(options?.fieldsRemap, RESERVED_MODEL_PROPS);
    }

    createModel(type: string): TJsonaModel {
        return {type};
    }

    setId(model: TJsonaModel, id: string | number) {
        model.id = id;
    }

    /** The model name of an attribute that fieldsRemap does not name. */
    protected toModelAttributeName(jsonName: string): string {
        return jsonName;
    }

    /** The model value of an attribute that goes onto the model, remapped or not; values kept aside stay as sent. */
    protected toModelAttributeValue(value: unknown): unknown {
        return value;
    }

    /** The model name of a relationship that fieldsRemap does not name. */
    protected toModelRelationshipName(jsonName: string): string {
        return jsonName;
    }

    /** Whether a plain (not remapped) field may not take this model name: Jsona's own names and remap targets are never free. */
    protected checkIsModelNameReserved(modelName: string): boolean {
        return reservedModelProps.has(modelName) || Boolean(this.fieldsRemap?.targets.has(modelName));
    }

    /** The built-in class whose methods this mapper has, unless it overrides them. */
    protected getBuiltInMethods(): JsonPropertiesMapper {
        return JsonPropertiesMapper.prototype;
    }

    /**
     * Whether a method that may write fields onto the model is not the built-in one: overridden, or assigned on the instance.
     * Runs twice per model, so the methods are compared one by one: a loop over their names is measurably slower.
     */
    protected checkHasOwnModelWriters(): boolean {
        const builtIn = this.getBuiltInMethods();
        return this.createModel !== builtIn.createModel
            || this.setId !== builtIn.setId
            || this.setAttributes !== builtIn.setAttributes
            || this.setMeta !== builtIn.setMeta
            || this.setLinks !== builtIn.setLinks
            || this.setResourceIdObjMeta !== builtIn.setResourceIdObjMeta
            || this.setRelationships !== builtIn.setRelationships
            || this.setRelationshipLinks !== builtIn.setRelationshipLinks
            || this.setRelationshipMeta !== builtIn.setRelationshipMeta;
    }

    /**
     * Whether the names of this model's attributes are remembered, because the model itself will not tell them from other fields. The
     * built-in createModel returns plain objects only: any other model comes from a mapper that calls this one instead of extending it.
     */
    protected checkIsRememberingNames(model: TJsonaModel): boolean {
        return this.checkHasOwnModelWriters() || !isPlainObject(model);
    }

    /** Remembers the model names that attributes took, where checkIsRememberingNames says so. */
    protected rememberAttributeNames(model: TJsonaModel, names: Set<string>): void {
        if (!this.checkIsRememberingNames(model)) {
            return;
        }
        const rememberedNames = this.attributeNamesByModel.get(model);
        if (rememberedNames) {
            names.forEach((name) => rememberedNames.add(name));
        } else {
            this.attributeNamesByModel.set(model, names);
        }
    }

    /**
     * Whether an attribute has this model name. On a model that only built-in methods wrote, every own property but Jsona's own names
     * (checked before) and the relationships set earlier is an attribute.
     */
    protected checkIsAttributeName(model: TJsonaModel, modelName: string, isRememberingNames: boolean): boolean {
        if (isRememberingNames) {
            return Boolean(this.attributeNamesByModel.get(model)?.has(modelName));
        }
        if (!Object.prototype.hasOwnProperty.call(model, modelName)) {
            return false;
        }
        const relationshipNames = model[RELATIONSHIP_NAMES_PROP];
        return !Array.isArray(relationshipNames) || relationshipNames.indexOf(modelName) === -1;
    }

    /** The model's container for fields kept aside, created on first use. */
    protected getNonStandardContainer(model: TJsonaModel, containerName: string): TAnyKeyValueObject {
        const container = Object.prototype.hasOwnProperty.call(model, containerName) ? model[containerName] : undefined;
        if (isPlainObject(container)) {
            return container;
        }
        return model[containerName] = {};
    }

    setAttributes(model: TJsonaModel, attributes: TAnyKeyValueObject) {
        const remappedNames = this.fieldsRemap?.attributes.toModel;
        const jsonNames = Object.keys(attributes);
        // an attribute set by an earlier call may be replaced; one of this call may not
        const newNames = new Set<string>();

        // remapped attributes first: their model names are theirs, whatever the order of the body
        if (remappedNames) {
            for (const jsonName of jsonNames) {
                const modelName = remappedNames[jsonName];
                if (modelName !== undefined) {
                    model[modelName] = this.toModelAttributeValue(attributes[jsonName]);
                    newNames.add(modelName);
                }
            }
        }

        let nonStandardAttributes: TAnyKeyValueObject | undefined;
        for (const jsonName of jsonNames) {
            // "__proto__" from parsed JSON is an own key here; assigned to the model it would replace the model's prototype.
            if (checkIsPrototypeSetterKey(jsonName) || remappedNames?.[jsonName] !== undefined) {
                continue;
            }
            const modelName = this.toModelAttributeName(jsonName);
            if (checkIsPrototypeSetterKey(modelName)) {
                continue;
            }
            if (this.checkIsModelNameReserved(modelName) || newNames.has(modelName)) {
                nonStandardAttributes ??= this.getNonStandardContainer(model, NON_STANDARD_ATTRIBUTES_PROP);
                nonStandardAttributes[jsonName] = attributes[jsonName];
            } else {
                model[modelName] = this.toModelAttributeValue(attributes[jsonName]);
                newNames.add(modelName);
            }
        }

        this.rememberAttributeNames(model, newNames);
    }

    setMeta(model: TJsonaModel, meta: TAnyKeyValueObject) {
        model.meta = meta;
    }

    setLinks(model: TJsonaModel, links: TJsonApiLinks) {
        model.links = links;
    }

    setResourceIdObjMeta(model: TJsonaModel, meta: TResourceIdObj) {
        model.resourceIdObjMeta = meta;
    }

    setRelationships(model: TJsonaModel, relationships: TJsonaRelationships) {
        const remappedNames = this.fieldsRemap?.relationships.toModel;
        const isRememberingNames = this.checkIsRememberingNames(model);
        const jsonNames = Object.keys(relationships);
        // a relationship set by an earlier call may be replaced, as before; one of this call may not
        const newNames = new Set<string>();

        if (remappedNames) {
            for (const jsonName of jsonNames) {
                const modelName = remappedNames[jsonName];
                if (modelName !== undefined) {
                    setRelation(model, modelName, relationships[jsonName]);
                    newNames.add(modelName);
                }
            }
        }

        let nonStandardRelationships: TAnyKeyValueObject | undefined;
        for (const jsonName of jsonNames) {
            if (!checkIsSafeKey(jsonName) || remappedNames?.[jsonName] !== undefined) {
                continue;
            }
            const modelName = this.toModelRelationshipName(jsonName);
            if (checkIsPrototypeSetterKey(modelName)) {
                continue;
            }
            if (
                this.checkIsModelNameReserved(modelName)
                || newNames.has(modelName)
                || this.checkIsAttributeName(model, modelName, isRememberingNames)
            ) {
                nonStandardRelationships ??= this.getNonStandardContainer(model, NON_STANDARD_RELATIONSHIPS_PROP);
                setRelation(nonStandardRelationships, jsonName, relationships[jsonName]);
            } else {
                setRelation(model, modelName, relationships[jsonName]);
                newNames.add(modelName);
            }
        }

        const storedNames = model[RELATIONSHIP_NAMES_PROP];
        const currentNames = Array.isArray(storedNames) ? storedNames.filter(checkIsSafeKey) : [];

        if (currentNames.length) {
            model[RELATIONSHIP_NAMES_PROP] = [...currentNames, ...newNames].filter((value, i, self) => self.indexOf(value) === i);
        } else {
            model[RELATIONSHIP_NAMES_PROP] = [...newNames];
        }
    }

    /**
     * Gets the relationship's name as in the body, also for a remapped relationship or one in nonStandardRelationships.
     * Inherit your IJsonPropertiesMapper and overload this method, if you want to handle relationship links.
     */
    setRelationshipLinks(parentModel: TJsonaModel, relationName: string, links: TJsonApiLinks) {
    }

    /**
     * Gets the relationship's name as in the body, also for a remapped relationship or one in nonStandardRelationships.
     * Inherit your IJsonPropertiesMapper and overload this method, if you want to handle relationship meta.
     */
    setRelationshipMeta(parentModel: TJsonaModel, relationName: string, links: TAnyKeyValueObject) {
    }
}
