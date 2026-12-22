import {
    IModelPropertiesMapper,
    IModelsSerializerConstructor,
    IJsonDeserializerConstructor,
    IJsonPropertiesMapper,
    TJsonaDenormalizedIncludeNames,
    TJsonaNormalizedIncludeNamesTree,
    TJsonaModel,
    TJsonApiBody,
    TReduxObject,
    IDeserializeCacheConstructor,
    TDeserializeOptions
} from './JsonaTypes.js';

import {checkIsRecord, checkIsScalar, checkIsValidResourceId, jsonParse} from './utils.js';
import ModelsSerializer from './builders/ModelsSerializer.js';
import JsonDeserializer from './builders/JsonDeserializer.js';
import ReduxObjectDenormalizer from './builders/ReduxObjectDenormalizer.js';

import {
    ModelPropertiesMapper,
    JsonPropertiesMapper
} from './simplePropertyMappers.js';

import { DeserializeCache } from './cache.js';

class Jsona {

    public modelPropertiesMapper: IModelPropertiesMapper = new ModelPropertiesMapper();
    public jsonPropertiesMapper: IJsonPropertiesMapper = new JsonPropertiesMapper();
    public DeserializeCache: IDeserializeCacheConstructor = DeserializeCache;
    public ModelsSerializer: IModelsSerializerConstructor = ModelsSerializer;
    public JsonDeserializer: IJsonDeserializerConstructor = JsonDeserializer;

    constructor(params?: {
        modelPropertiesMapper?: IModelPropertiesMapper,
        jsonPropertiesMapper?: IJsonPropertiesMapper,
        DeserializeCache?: IDeserializeCacheConstructor,
        ModelsSerializer?: IModelsSerializerConstructor,
        JsonDeserializer?: IJsonDeserializerConstructor,
    }) {
        if (params && params.modelPropertiesMapper) {
            this.modelPropertiesMapper = params.modelPropertiesMapper;
        }
        if (params && params.jsonPropertiesMapper) {
            this.jsonPropertiesMapper = params.jsonPropertiesMapper;
        }
        if (params && params.DeserializeCache) {
            this.DeserializeCache = params.DeserializeCache;
        }
        if (params && params.ModelsSerializer) {
            this.ModelsSerializer = params.ModelsSerializer;
        }
        if (params && params.JsonDeserializer) {
            this.JsonDeserializer = params.JsonDeserializer;
        }
    }

    /**
     * serialize
     * Creates JSON, compatible with json:api specification from Jsona model(s).
     */
    serialize({
                  stuff, includeNames}: {
            stuff: TJsonaModel | Array<TJsonaModel>,
            includeNames?: TJsonaDenormalizedIncludeNames | TJsonaNormalizedIncludeNamesTree
        }
    ): TJsonApiBody {
        if (!stuff) {
            throw new Error('Jsona can not serialize, stuff is not passed');
        }

        const jsonBuilder = new this.ModelsSerializer(this.modelPropertiesMapper);

        jsonBuilder.setStuff(stuff);

        if (includeNames) {
            jsonBuilder.setIncludeNames(includeNames);
        }

        return jsonBuilder.build();
    }

    /**
     * deserialize
     * Creates Jsona model(s) from JSON, compatible with json:api specification.
     */
    deserialize(body: TJsonApiBody | string, options?: TDeserializeOptions): TJsonaModel | Array<TJsonaModel> {
        if (!body) {
            throw new Error('Jsona can not deserialize, body is not passed');
        }

        const deserializeCache = new this.DeserializeCache();
        const modelBuilder = new this.JsonDeserializer(this.jsonPropertiesMapper, deserializeCache, options);

        const parsedBody = typeof body === 'string' ? jsonParse(body) : body;

        if (!checkIsRecord(parsedBody)) {
            console.warn('Jsona: deserialize got a body that is not a JSON:API document, an object');
        }

        // not replaced when it is an array, say: a custom JsonDeserializer may read it
        modelBuilder.setJsonParsedObject((parsedBody ?? {}) as TJsonApiBody);

        return modelBuilder.build();
    }

    /**
     * denormalizeReduxObject
     * Creates Jsona model(s) from ReduxObject, that creates by json-api-normalizer
     * https://github.com/yury-dymov/json-api-normalizer
     *
     */
    denormalizeReduxObject(
        {reduxObject, entityType, entityIds, returnBuilderInRelations = false}: {
            reduxObject: TReduxObject,
            entityType: string,
            entityIds?: string | Array<string>,
            returnBuilderInRelations?: boolean,
        }
    ): null | TJsonaModel | Array<TJsonaModel> {

        if (!reduxObject) {
            throw new Error('Jsona can not denormalize ReduxObject, incorrect reduxObject passed');
        }
        if (!entityType || !checkIsScalar(entityType)) {
            throw new Error('Jsona can not denormalize ReduxObject, entityType is not passed or is not a string');
        }
        if (!Array.isArray(entityIds) && !checkIsValidResourceId(entityIds)) {
            throw new Error('Jsona can not denormalize ReduxObject, invalid entity id');
        }

        const modelBuilder = new ReduxObjectDenormalizer(this.jsonPropertiesMapper);

        modelBuilder.setReduxObject(reduxObject);
        modelBuilder.setEntityType(entityType);
        modelBuilder.setReturnBuilderInRelations(returnBuilderInRelations);

        if (entityIds) {
            modelBuilder.setEntityIds(
                Array.isArray(entityIds) ? entityIds : entityIds.toString()
            );
        }

        return modelBuilder.build();
    }

}

export default Jsona;
