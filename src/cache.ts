import {
    IDeserializeCache, TAnyKeyValueObject, TJsonaModel, TJsonApiData, TResourceIdObj
} from './JsonaTypes.js';
import { createLookupObject, createResourceKey } from './utils.js';


export function jsonStringify(json: TAnyKeyValueObject): string {
    try {
        const encoded = JSON.stringify(json);
        if (encoded !== undefined) return encoded;
    } catch {
        // A caller's toJSON error can contain private data.
    }
    throw new Error('Jsona can not deserialize, meta is not serializable');
}

export class DeserializeCache implements IDeserializeCache {

    protected cachedModels = createLookupObject<TJsonaModel>();
    /**
     * A short number per distinct meta content, which keys use instead of the meta itself: a key stays small however big the meta,
     * and each meta object is serialized once. Without it, every linkage to a resource with a large meta serialized that meta again,
     * so a body under 1 MB blocked the process for tens of seconds. Equal metas still share their number, as they shared the key.
     */
    protected metaNumbersByObject = new WeakMap<object, number>();
    protected metaNumbersByObjectJson = new Map<string, number>();
    protected metaNumbersByValue = new Map<unknown, number>();
    protected lastMetaNumber = 0;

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
        const keyParts = [createResourceKey(data.type, data.id), this.getMetaNumber(data.meta)];

        if (resourceIdObject) {
            keyParts.push(createResourceKey(resourceIdObject.type, resourceIdObject.id), this.getMetaNumber(resourceIdObject.meta));
        }

        return JSON.stringify(keyParts);
    }

    /** The meta's number for a key: 0 for no meta. An object is numbered by its serialized content, any other value by itself. */
    protected getMetaNumber(meta: unknown): number {
        if (!meta) {
            return 0;
        }

        if (typeof meta !== 'object') {
            return this.getNumberIn(this.metaNumbersByValue, meta);
        }

        let metaNumber = this.metaNumbersByObject.get(meta);

        if (metaNumber === undefined) {
            metaNumber = this.getNumberIn(this.metaNumbersByObjectJson, jsonStringify(meta));
            this.metaNumbersByObject.set(meta, metaNumber);
        }

        return metaNumber;
    }

    protected getNumberIn<T>(numbers: Map<T, number>, content: T): number {
        let contentNumber = numbers.get(content);

        if (contentNumber === undefined) {
            this.lastMetaNumber += 1;
            contentNumber = this.lastMetaNumber;
            numbers.set(content, contentNumber);
        }

        return contentNumber;
    }

}
