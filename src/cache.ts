import {
    IDeserializeCache, TAnyKeyValueObject, TJsonaModel, TJsonApiData, TResourceIdObj
} from './JsonaTypes';
import { createLookupObject, createResourceKey } from './utils';


export function jsonStringify(json: TAnyKeyValueObject): string {
    let stringified;

    try {
        stringified = JSON.stringify(json);
    } catch (e) {
        stringified = '';
        console.warn(e);
    }

    return stringified;
}

export class DeserializeCache implements IDeserializeCache {

    protected cachedModels = createLookupObject<TJsonaModel>();

    getCachedModel(data:TJsonApiData, resourceIdObject: TResourceIdObj) {
        const entityKey = this.createCacheKey(data, resourceIdObject);
        return this.cachedModels[entityKey] || null;
    }

    handleModel(model: TJsonaModel, data: TJsonApiData, resourceIdObject: TResourceIdObj) {
        const entityKey = this.createCacheKey(data, resourceIdObject);
        const dataWithPayload = data.attributes || data.relationships;

        if (entityKey && dataWithPayload) {
            this.cachedModels[entityKey] = model;
        }
    }

    createCacheKey(data, resourceIdObject?: TResourceIdObj) {
        // resourceIdObject.meta sets to model in simplePropertyMappers.ts, so it should be used here too
        // cache in this case probably will be redundant
        if (!data.id || !data.type) {
            return;
        }

        // A JSON array of the parts: no type, id or meta can run into the next part and read as another resource's key.
        const keyParts = [createResourceKey(data.type, data.id), data.meta ? jsonStringify(data.meta) : ''];

        if (resourceIdObject) {
            keyParts.push(
                createResourceKey(resourceIdObject.type, resourceIdObject.id),
                resourceIdObject.meta ? jsonStringify(resourceIdObject.meta) : '',
            );
        }

        return JSON.stringify(keyParts);
    }

}
