type AtLeastOneProperty<T, U = {[K in keyof T]: Pick<T, K> }> = Partial<T> & U[keyof U];

export interface IModelPropertiesMapper {
    getId(model: TJsonaModel): string | number;
    getType(model: TJsonaModel): string;
    getAttributes(model: TJsonaModel): TAnyKeyValueObject;
    getRelationships(model: TJsonaModel): TJsonaRelationships;
}

export interface IJsonPropertiesMapper {
    createModel(type: string): TJsonaModel;
    setId(model: TJsonaModel, id: string | number): void;
    setAttributes(model: TJsonaModel, attributes: TAnyKeyValueObject): void;
    setMeta(model: TJsonaModel, meta: TAnyKeyValueObject): void;
    setLinks(model: TJsonaModel, links: TAnyKeyValueObject): void;
    setResourceIdObjMeta(model: TJsonaModel, meta: unknown): void;
    setRelationships(model: TJsonaModel, relationships: TJsonaRelationships): void;
    setRelationshipLinks(parentModel: TJsonaModel, relationName: string, links: TJsonApiLinks): void;
    setRelationshipMeta(parentModel: TJsonaModel, relationName: string, meta: TAnyKeyValueObject): void;
}

export interface IJsonaModelBuilder {
    build(): TJsonaModel | Array<TJsonaModel>;
}

export interface IDeserializeCache {
    getCachedModel(data: TJsonApiData, resourceIdObject: TResourceIdObj): TJsonaModel | null;
    handleModel(model: TJsonaModel, data: TJsonApiData, resourceIdObject: TResourceIdObj): void;
    createCacheKey(data: TJsonApiData, resourceIdObject: TResourceIdObj): string;
}

export interface IDeserializeCacheConstructor {
    new(): IDeserializeCache;
}

export interface IJsonaDeserializer extends IJsonaModelBuilder {
    setDeserializeCache(dc: IDeserializeCache): void;
    setPropertiesMapper(pm: IJsonPropertiesMapper): void;
    setJsonParsedObject(body: TJsonApiBody): void;
    buildModelByData(data: TJsonApiData): TJsonaModel;
    buildRelationsByData(data: TJsonApiData, model: TJsonaModel): TJsonaRelationships | null;
    buildDataFromIncludedOrData(id: string | number, type: string): TJsonApiData;
    buildDataInObject(): { [key: string]: TJsonApiData };
    buildIncludedInObject(): { [key: string]: TJsonApiData };
}

export interface IJsonDeserializerConstructor {
    new(propertiesMapper: IJsonPropertiesMapper, deserializeCache: IDeserializeCache, options?: TDeserializeOptions): IJsonaDeserializer;
}

export interface IModelsSerializer {
    setPropertiesMapper(propertiesMapper: IModelPropertiesMapper): void;
    setStuff(stuff:  TJsonaModel | TJsonaModel[]): void;
    setIncludeNames(includeNames: TJsonaDenormalizedIncludeNames | TJsonaNormalizedIncludeNamesTree): void;
    build(): TJsonApiBody;
    buildDataByModel(model: TJsonaModel | null): TJsonApiData;
    buildRelationshipsByModel(model: TJsonaModel): TJsonApiRelationships;
    buildIncludedByModel(
      model: TJsonaModel,
      includeTree: TJsonaNormalizedIncludeNamesTree,
      builtIncluded: TJsonaUniqueIncluded
    ): void;
    buildIncludedItem(
      relationModel: TJsonaModel,
      subIncludeTree: TJsonaNormalizedIncludeNamesTree,
      builtIncluded: TJsonaUniqueIncluded
    ): void;
}

export interface IModelsSerializerConstructor {
    new(propertiesMapper?: IModelPropertiesMapper): IModelsSerializer;
}

export type TDeserializeOptions = {
    preferNestedDataFromData?: boolean,
    /**
     * How much work building further models of resources that were already built may take, in units of a link to a model already
     * built: a copied or converted field costs 2, a relationship 6 (8 when its name is converted), a link that creates a new model 14.
     * Past it deserialize throws. By default 4000000, or for a larger body 300 times the work of the first models, but at most 6 per
     * character of the first models. Raise it for a trusted API, lower it for untrusted bodies.
     */
    repeatedModelsWorkLimit?: number,
}

export type TAnyKeyValueObject = {
    [key: string]: any
};

export type TJsonApiBody = {
    data?: TJsonApiData | TJsonApiData[];
    included?: Array<TJsonApiData>;
};


export type TJsonApiData = {
    type: string;
    id?: string|number;
    attributes?: TAnyKeyValueObject;
    meta?: TAnyKeyValueObject;
    links?: TJsonApiLinks;
    relationships?: TJsonApiRelationships;
};

export type TJsonApiRelationshipData = {
    type: string;
    id: string | number;
    meta?: TAnyKeyValueObject
    [propertyName: string]: any
};

type FullTJsonApiRelation = {
    data: TJsonApiRelationshipData | Array<TJsonApiRelationshipData> | null
    links: TJsonApiLinks
    meta: TAnyKeyValueObject
}

export type TJsonApiRelation = AtLeastOneProperty<FullTJsonApiRelation>;

type LinkKey = "self" | "related" | "first" | "prev" | "next" | "last";

// https://jsonapi.org/format/#document-links
type LinkObjectMember = string | { href?: string; meta?: TAnyKeyValueObject } | null;

export type TJsonApiLinks = {
    [key in LinkKey]?: LinkObjectMember;
};

export type TJsonApiRelationships = {
    [relationName: string]: TJsonApiRelation
};

export type TJsonaUniqueIncluded = {
    [entityTypeId: string]: TJsonApiData
};

/**
 * TJsonaDenormalizedIncludeNames example:
 * 'user.town.country'
 */
export type TJsonaIncludeNamesChain = string;

/**
 * TJsonaDenormalizedIncludeNames example:
 * ['user', 'user.town', 'user.town.country', 'comments', 'comments.author']
 */
export type TJsonaDenormalizedIncludeNames = Array<TJsonaIncludeNamesChain>;

/**
 * TJsonaNormalizedIncludeNamesTree example:
 * {
 *  user: {
 *      town: {
 *          country: null
 *      }
 *  comments: {
 *      author: null
 *  }
 */
export type TJsonaNormalizedIncludeNamesTree = {
    [relationName: string]: null | TJsonaNormalizedIncludeNamesTree
};

/** Relationships the model keeps aside, by their names in the body: related models, or null for `data: null`. */
export type TJsonaNonStandardRelationships = {
    [relationName: string]: TJsonaModel | Array<TJsonaModel> | null
};

export type TJsonaModel = {
    /**
     * Attributes whose model property name Jsona owns or another field already took, by their names in the body, values as sent.
     * Present only when there is one. Raw input: never validated.
     */
    nonStandardAttributes?: TAnyKeyValueObject,
    /** Relationships placed aside for the same reasons, by their names in the body. Present only when there is one. */
    nonStandardRelationships?: TJsonaNonStandardRelationships,
    [propertyName: string]: any
};

export type TResourceIdObj = TJsonApiRelationshipData & {
    type: string,
};

export type TJsonaRelationshipBuild = () => (TJsonaModel | Array<TJsonaModel>);

export type TJsonaRelationships = {
    [relationName: string]: TJsonaRelationshipBuild | TJsonaModel | Array<TJsonaModel>
};

export type TReduxObject = {
    [entityType: string]: {
        [entityId: string]: TReduxObjectModel
    }
};

export type TReduxObjectModel = {
    id: number | string,
    attributes?: TAnyKeyValueObject,
    relationships?: TJsonApiRelationships
};

export type TReduxObjectRelation = {
    data: {
        // '1' or something like '1,12,44' for one-to-many relationships, ['1', '12', '44'] is reserved for future
        id: string | Array<string>,
        type: string,
    }
}

/**
 * Model property names for attributes and relationships, by their names in the body, one section each:
 * `{ attributes: { type: 'kind' }, relationships: { type: 'kindModel' } }`. A remapped field goes onto the model under the new name,
 * and serialize gives it back its own name. Names are used verbatim: the switch-case mappers convert neither side.
 */
export type TJsonaFieldsRemap = {
    attributes?: { [jsonName: string]: string },
    relationships?: { [jsonName: string]: string },
};

export type JsonPropertiesMapperOptionsType = {
    fieldsRemap?: TJsonaFieldsRemap,
};

export type ModelPropertiesMapperOptionsType = {
    fieldsRemap?: TJsonaFieldsRemap,
};

export type SwitchCaseModelMapperOptionsType = ModelPropertiesMapperOptionsType & {
    switchAttributes?: boolean,
    switchRelationships?: boolean,
    switchType?: boolean,
    switchChar?: string,
};
export type SwitchCaseJsonMapperOptionsType = JsonPropertiesMapperOptionsType & {
    camelizeAttributes?: boolean,
    camelizeRelationships?: boolean,
    camelizeType?: boolean,
    camelizeMeta?: boolean,
    switchChar?: string,
};
