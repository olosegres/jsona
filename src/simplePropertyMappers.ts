import {
    IModelPropertiesMapper,
    IJsonPropertiesMapper,
    TAnyKeyValueObject,
    TJsonaModel,
    TJsonaRelationships, TJsonaRelationshipBuild, TJsonApiLinks, TResourceIdObj
} from './JsonaTypes.js';
import { checkHasModelProperty, checkIsPrototypeSetterKey, checkIsSafeKey, createLookupObject } from './utils.js';

export const RELATIONSHIP_NAMES_PROP = 'relationshipNames';

export class ModelPropertiesMapper implements IModelPropertiesMapper {

    getId(model: TJsonaModel) {
        return model.id;
    }

    getType(model: TJsonaModel) {
        return model.type;
    }

    getAttributes(model: TJsonaModel) {
        let exceptProps = ['id', 'type', RELATIONSHIP_NAMES_PROP];

        if (Array.isArray(model[RELATIONSHIP_NAMES_PROP])) {

            exceptProps.push(...model[RELATIONSHIP_NAMES_PROP]);

        } else if (model[RELATIONSHIP_NAMES_PROP]) {
            // its value is never logged: it may be anything, personal data included
            console.warn(
                `Can't getAttributes correctly, '${RELATIONSHIP_NAMES_PROP}' property of ${model.type}-${model.id} model
                isn't array of relationship names`
            );
        }

        const attributes = {};
        Object.keys(model).forEach((attrName) => {
            if (exceptProps.indexOf(attrName) === -1 && !checkIsPrototypeSetterKey(attrName)) {
                attributes[attrName] = model[attrName];
            }
        });

        return attributes;
    }

    getRelationships(model: TJsonaModel) {
        const relationshipNames = model[RELATIONSHIP_NAMES_PROP];

        if (!relationshipNames || Array.isArray(relationshipNames) && !relationshipNames.length) {
            return;
        } else if (relationshipNames && !Array.isArray(relationshipNames)) {
            console.warn(
                `Can't getRelationships correctly,
                '${RELATIONSHIP_NAMES_PROP}' property of ${model.type}-${model.id} model
                isn't array of relationship names`
            );
            return;
        }

        // Names from the model, which may come from input: strings only, never "__proto__", and read from the model itself or its
        // class (own lazy getters, explicit nulls, class accessors), never from Object.prototype.
        const relationships = createLookupObject<TJsonaRelationships[string]>();
        relationshipNames.forEach((relationName) => {
            if (!checkIsSafeKey(relationName) || !checkHasModelProperty(model, relationName)) {
                return;
            }
            const relation = model[relationName];
            if (relation !== undefined) {
                relationships[relationName] = relation;
            }
        });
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

export class JsonPropertiesMapper implements IJsonPropertiesMapper {

    createModel(type: string): TJsonaModel {
        return {type};
    }

    setId(model: TJsonaModel, id: string | number) {
        model.id = id;
    }

    setAttributes(model: TJsonaModel, attributes: TAnyKeyValueObject) {
        // "__proto__" from parsed JSON is an own key here; assigned to the model it would replace the model's prototype.
        // relationshipNames is this mapper's own field: from input it would decide which attributes serialize drops.
        Object.keys(attributes).forEach((propName) => {
            if (!checkIsPrototypeSetterKey(propName) && propName !== RELATIONSHIP_NAMES_PROP) {
                model[propName] = attributes[propName];
            }
        });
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
        const newNames = Object.keys(relationships).filter((name) => checkIsSafeKey(name) && name !== RELATIONSHIP_NAMES_PROP);

        newNames.forEach((propName) => {
            if (typeof relationships[propName] === 'function') {
                defineRelationGetter(model, propName, <TJsonaRelationshipBuild> relationships[propName]);
            } else {
                model[propName] = relationships[propName];
            }
        });

        const storedNames = model[RELATIONSHIP_NAMES_PROP];
        const currentNames = Array.isArray(storedNames) ? storedNames.filter(checkIsSafeKey) : [];

        if (currentNames.length) {
            model[RELATIONSHIP_NAMES_PROP] = [...currentNames, ...newNames].filter((value, i, self) => self.indexOf(value) === i);
        } else {
            model[RELATIONSHIP_NAMES_PROP] = newNames;
        }
    }

    setRelationshipLinks(parentModel: TJsonaModel, relationName: string, links: TJsonApiLinks) {
        // inherit your IJsonPropertiesMapper and overload this method, if you want to handle relationship links
    }

    setRelationshipMeta(parentModel: TJsonaModel, relationName: string, links: TAnyKeyValueObject) {
        // inherit your IJsonPropertiesMapper and overload this method, if you want to handle relationship meta
    }
}
