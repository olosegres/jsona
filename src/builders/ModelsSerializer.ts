import {
    TJsonaModel,
    TJsonApiBody,
    TJsonApiData,
    TJsonaDenormalizedIncludeNames,
    TJsonaNormalizedIncludeNamesTree,
    TJsonaUniqueIncluded,
    IModelPropertiesMapper,
    IModelsSerializer,
} from '../JsonaTypes';

import {
    checkIsPrototypeSetterKey,
    checkIsValidResourceType,
    createIncludeNamesTree,
    createLookupObject,
    createResourceKey,
    getOwnProperty,
} from '../utils';

export class ModelsSerializer implements IModelsSerializer {

    protected propertiesMapper: IModelPropertiesMapper;
    protected stuff: TJsonaModel | Array<TJsonaModel>;
    protected includeNamesTree: TJsonaNormalizedIncludeNamesTree;
    private buildIncludedIndex: number;

    constructor(propertiesMapper?: IModelPropertiesMapper) {
        propertiesMapper && this.setPropertiesMapper(propertiesMapper);
        this.buildIncludedIndex = 0;
    }

    setPropertiesMapper(propertiesMapper: IModelPropertiesMapper) {
        this.propertiesMapper = propertiesMapper;
    }

    setStuff(stuff: TJsonaModel | TJsonaModel[]) {
        this.stuff = stuff;
    }

    setIncludeNames(includeNames: TJsonaDenormalizedIncludeNames | TJsonaNormalizedIncludeNamesTree) {
        if (Array.isArray(includeNames)) {
            const includeNamesTree = createLookupObject<TJsonaNormalizedIncludeNamesTree | null>();
            includeNames.forEach((namesChain) => {
                createIncludeNamesTree(namesChain, includeNamesTree);
            });
            this.includeNamesTree = includeNamesTree;
        } else {
            this.includeNamesTree = includeNames;
        }
    }

    build(): TJsonApiBody {
        const {stuff, propertiesMapper} = this;

        if (!propertiesMapper || typeof propertiesMapper !== 'object') {
            throw new Error('ModelsSerializer cannot build, propertiesMapper is not set');
        } else if (!stuff || typeof stuff !== 'object') {
            throw new Error('ModelsSerializer cannot build, stuff is not set');
        }

        const body: TJsonApiBody = {};
        // Keyed by type and id from the models: no prototype, so no key resolves to an inherited member.
        const uniqueIncluded: TJsonaUniqueIncluded = createLookupObject<TJsonApiData>();

        if (stuff && Array.isArray(stuff)) {
            const collectionLength = stuff.length;
            const data = [];

            for (let i = 0; i < collectionLength; i++) {
                data.push(
                  this.buildDataByModel(stuff[i])
                );

                this.buildIncludedByModel(
                  stuff[i],
                  this.includeNamesTree,
                  uniqueIncluded
                );
            }

            body['data'] = data;

        } else if (stuff) {
            body['data'] = this.buildDataByModel(stuff);

            this.buildIncludedByModel(
              stuff,
              this.includeNamesTree,
              uniqueIncluded
            );
        } else if (stuff === null) {
            body['data'] = null;
        }

        if (Object.keys(uniqueIncluded).length) {
            body['included'] = Object.values(uniqueIncluded);
        }

        return body;
    }

    buildDataByModel(model: TJsonaModel | null): TJsonApiData {
        const id = this.propertiesMapper.getId(model);
        const type = this.propertiesMapper.getType(model);
        const attributes = this.propertiesMapper.getAttributes(model);
        const data = { type,
            ...(typeof id !== 'undefined' ? { id } : {}),
            ...(typeof attributes !== 'undefined' ? { attributes } : {}),
        };

        if (typeof data.type !== 'string' || !data.type) {
            console.warn('ModelsSerializer cannot buildDataByModel, type is not set or incorrect', model);
            throw new Error('ModelsSerializer cannot buildDataByModel, type is not set or incorrect');
        }

        const relationships = this.buildRelationshipsByModel(model);

        if (relationships && Object.keys(relationships).length) {
            data['relationships'] = relationships;
        }

        return data;
    }

    buildResourceObjectPart(relation: TJsonaModel) {
        const id = this.propertiesMapper.getId(relation);
        const type = this.propertiesMapper.getType(relation);

        return {
            type,
            ...(typeof id === 'undefined' ? {} : { id }),
        };
    }

    buildRelationshipsByModel(model: TJsonaModel) {
        const relations = this.propertiesMapper.getRelationships(model);

        if (!relations || !Object.keys(relations).length) {
            return;
        }

        const relationships = {};

        Object.keys(relations).forEach((k) => {
            if (checkIsPrototypeSetterKey(k)) {
                return;
            }

            const relation = relations[k];

            if (Array.isArray(relation)) {
                const relationshipData = [];

                for (const relationItem of relation) {
                    const relationshipDataItem = this.buildResourceObjectPart(relationItem);

                    if (checkIsValidResourceType(relationshipDataItem.type)) {
                        relationshipData.push(relationshipDataItem);
                    } else {
                        console.error(
                          `Can't create data item for relationship ${k},
                            it doesn't have 'id' or 'type', it was skipped`,
                          relationItem
                        );
                    }
                }

                relationships[k] = {
                    data: relationshipData
                };
            } else if (relation) {
                const item = this.buildResourceObjectPart(relation);

                if (checkIsValidResourceType(item.type)) {
                    relationships[k] = {
                        data: item
                    };
                } else {
                    console.error(
                      `Can't create data for relationship ${k}, it doesn't have 'type', it was skipped`,
                      relation
                    );
                }
            } else {
                relationships[k] = {
                    data: relation
                };
            }
        });

        return relationships;
    }

    buildIncludedByModel(
      model: TJsonaModel,
      includeTree: TJsonaNormalizedIncludeNamesTree,
      builtIncluded: TJsonaUniqueIncluded = createLookupObject<TJsonApiData>()
    ): void {
        if (!includeTree || !Object.keys(includeTree).length) {
            return;
        }

        const modelRelationships = this.propertiesMapper.getRelationships(model);
        if (!modelRelationships || !Object.keys(modelRelationships).length) {
            return;
        }

        // The tree may come from the caller as an object: "__proto__" is never followed; everything is read as own properties, so an
        // include the model does not have (say "toString") is ignored instead of resolving to Object.prototype's member.
        const includeNames = Object.keys(includeTree).filter((name) => !checkIsPrototypeSetterKey(name));
        const includeNamesLength = includeNames.length;

        for (let i = 0; i < includeNamesLength; i++) {
            const currentRelationName = includeNames[i];
            const relation: TJsonaModel | Array<TJsonaModel> = getOwnProperty(modelRelationships, currentRelationName);

            if (relation) {
                if (Array.isArray(relation)) {
                    let relationModelsLength = relation.length;

                    for (let r = 0; r < relationModelsLength; r++) {
                        const relationModel: TJsonaModel = relation[r];
                        this.buildIncludedItem(relationModel, getOwnProperty(includeTree, currentRelationName), builtIncluded);
                    }
                } else {
                    this.buildIncludedItem(relation, getOwnProperty(includeTree, currentRelationName), builtIncluded);
                }
            }
        }
    }

    buildIncludedItem(
      relationModel: TJsonaModel,
      subIncludeTree: TJsonaNormalizedIncludeNamesTree,
      builtIncluded: TJsonaUniqueIncluded
    ) {
        const id = this.propertiesMapper.getId(relationModel);
        const type = this.propertiesMapper.getType(relationModel);

        if (!checkIsValidResourceType(type)) {
            console.error(`Can't include a related model, it doesn't have 'type', it was skipped`, relationModel);
            return;
        }

        let includeKey = createResourceKey(type, id);

        if (!id || !builtIncluded[includeKey]) {
            // create data by current entity if such included is not yet created
            if (includeKey in builtIncluded) {
                // another model without id: a numbered key, which no type and id give (theirs start with the type's length)
                includeKey = `#${this.buildIncludedIndex}:${includeKey}`;
                this.buildIncludedIndex += 1;
            }
            builtIncluded[includeKey] = this.buildDataByModel(relationModel);

            if (subIncludeTree) {
                this.buildIncludedByModel(relationModel, subIncludeTree, builtIncluded);
            }
        }
    }

}

export default ModelsSerializer;