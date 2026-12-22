import {
    IJsonaModelBuilder,
    IJsonPropertiesMapper,
    TJsonaModel,
    TJsonaRelationships,
    TReduxObject,
    TReduxObjectModel,
    TJsonApiRelationships,
    TJsonApiRelationshipData
} from '../JsonaTypes.js';
import {
    checkIsPrototypeSetterKey,
    checkIsRecord,
    checkIsValidResourceId,
    checkIsValidResourceType,
    createLookupObject,
    createResourceKey,
    getModelIdentity,
    getOwnProperty,
    warnIfIdentityReplaced,
} from '../utils.js';

class ReduxObjectDenormalizer implements IJsonaModelBuilder {

    protected propertiesMapper: IJsonPropertiesMapper;
    protected reduxObject: TReduxObject;
    protected entityType: string;
    protected ids?: string | Array<string>;
    protected returnBuilderInRelations: boolean;
    protected cachedModels = createLookupObject<TJsonaModel>();

    constructor(propertiesMapper) {
        this.setPropertiesMapper(propertiesMapper);
    }

    setPropertiesMapper(propertiesMapper: IJsonPropertiesMapper) {
        this.propertiesMapper = propertiesMapper;
    }

    setReduxObject(reduxObject: TReduxObject) {
        this.reduxObject = reduxObject;
    }
    setEntityType(entityType: string) {
        this.entityType = entityType;
    }

    setEntityIds(ids: string | Array<string>) {
        this.ids = ids;
    }

    setReturnBuilderInRelations(returnBuilderInRelations: boolean) {
        this.returnBuilderInRelations = returnBuilderInRelations;
    }

    build(): null | TJsonaModel | Array<TJsonaModel> {
        const {reduxObject, entityType, propertiesMapper} = this;

        if (!propertiesMapper || typeof propertiesMapper !== 'object') {
            throw new Error('ReduxObjectDenormalizer cannot build, propertiesMapper is not set');
        } else if (!reduxObject || typeof reduxObject !== 'object') {
            throw new Error('ReduxObjectDenormalizer cannot build, reduxObject is not set');
        } else if (!checkIsValidResourceType(entityType)) {
            throw new Error('ReduxObjectDenormalizer cannot build, entityType is not set');
        }

        const entities = getOwnProperty(reduxObject, entityType);

        if (!entities) {
            return null;
        }

        let {ids} = this;

        if (!ids) {
            ids = Object.keys(entities);
        }

        if (Array.isArray(ids)) {

            if (!ids.length) {
                return null;
            }

            const models = [];

            ids.forEach((id) => {
                const model = this.buildModel(entityType, id);
                if (model) {
                    models.push(model);
                }
            });

            return models;
        }

        return this.buildModel(entityType, ids);
    }

    buildModel(type: string, id: string | number): null | TJsonaModel {
        const {reduxObject} = this;

        if (!checkIsValidResourceType(type) || !checkIsValidResourceId(id)) {
            throw new Error('Jsona can not denormalize ReduxObject, invalid entity type or id');
        }

        // type and id come from the input's relationships: own properties only, never inherited members.
        const reduxObjectModel: TReduxObjectModel = getOwnProperty(getOwnProperty(reduxObject, type), id);

        if (!reduxObjectModel) {
            return null;
        }

        if (!checkIsValidResourceId(reduxObjectModel.id)) {
            throw new Error('Jsona can not denormalize ReduxObject, "id" of an entity must be a string or a number');
        }

        // checks for built model in cachedModels is a protection from creating models on recursive relationships
        const entityKey = createResourceKey(type, id);
        let model = this.cachedModels[entityKey];

        if (!model) {
            model = this.propertiesMapper.createModel(type);

            if (model) {
                this.cachedModels[entityKey] = model;

                this.propertiesMapper.setId(model, reduxObjectModel.id);
                const identity = getModelIdentity(model);

                if (reduxObjectModel.attributes) {
                    this.propertiesMapper.setAttributes(model, reduxObjectModel.attributes);
                }

                const relationships = this.buildRelationships(model, reduxObjectModel.relationships);

                if (relationships) {
                    this.propertiesMapper.setRelationships(model, relationships)
                }

                warnIfIdentityReplaced(model, identity, reduxObjectModel);
            }
        }

        return model;
    }

    buildRelationships(model: TJsonaModel, reduxObjectRelationships: TJsonApiRelationships): null | TJsonaRelationships {

        if (!reduxObjectRelationships) {
            return null;
        }
        const relationNames = Object.keys(reduxObjectRelationships)
            .filter((name) => !checkIsPrototypeSetterKey(name));

        if (!relationNames.length) {
            return null;
        }

        const relations = {};

        relationNames.forEach((relationName) => {
            const relation = reduxObjectRelationships[relationName];

            if (relation && relation.data != null) {
                if (this.returnBuilderInRelations) {
                    relations[relationName] = this.buildRelationModels.bind(this, relation.data);
                } else {
                    relations[relationName] = this.buildRelationModels(relation.data);
                }
            }

            if (relation && relation.links) {
                this.propertiesMapper.setRelationshipLinks(model, relationName, relation.links);
            }

            if (relation && relation.meta) {
                const {setRelationshipMeta} = this.propertiesMapper;
                if (setRelationshipMeta) { // support was added in patch release
                    setRelationshipMeta(model, relationName, relation.meta);
                }
            }
        });

        return Object.keys(relations).length ? relations : null;
    }

    buildRelationModels(
        data: TJsonApiRelationshipData | Array<TJsonApiRelationshipData>
    ): null | TJsonaModel | Array<TJsonaModel> {

        const resolve = (item: TJsonApiRelationshipData) => {
            if (!checkIsRecord(item) || item.id == null) {
                throw new Error('Jsona can not denormalize ReduxObject, invalid relationship identifier');
            }
            return this.buildModel(item.type, item.id) || item;
        };
        if (Array.isArray(data)) return data.map(resolve);
        if (checkIsRecord(data) && data.id === undefined && data.type === undefined) return null;
        return resolve(data);
    }
}

export default ReduxObjectDenormalizer;
