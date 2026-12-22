import {
    IDeserializeCache, TJsonaModel, TJsonApiData, TResourceIdObj
} from './JsonaTypes.js';
import { createLookupObject, createMetaKey, createResourceKey } from './utils.js';


export class DeserializeCache implements IDeserializeCache {

    protected cachedModels = createLookupObject<TJsonaModel>();
    /**
     * A short number per distinct meta content, which keys use instead of the meta itself: a key stays small however big the meta,
     * and each meta object is serialized once. Without it, every linkage to a resource with a large meta serialized that meta again,
     * so a body under 1 MB blocked the process for tens of seconds. Equal metas still share their number, as they shared the key.
     */
    protected metaNumbersByObject = new WeakMap<object, number>();
    protected metaNumbersByObjectJson = new Map<unknown, number>();
    protected metaNumbersByValue = new Map<unknown, number>();
    protected lastMetaNumber = 0;
    /** The key of each link object, for the resource it was made with: a resource built again repeats its links. */
    protected keysByLinkage = new WeakMap<object, { data: TJsonApiData, key: string }>();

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

        const isMemoized = typeof resourceIdObject === 'object' && resourceIdObject !== null;
        const memoized = isMemoized ? this.keysByLinkage.get(resourceIdObject) : undefined;

        if (memoized?.data === data) {
            return memoized.key;
        }

        // A JSON array of the parts: no type, id or meta can run into the next part and read as another resource's key.
        const keyParts = [createResourceKey(data.type, data.id), this.getMetaNumber(data.meta)];

        if (resourceIdObject) {
            keyParts.push(createResourceKey(resourceIdObject.type, resourceIdObject.id), this.getMetaNumber(resourceIdObject.meta));
        }

        const key = JSON.stringify(keyParts);

        if (isMemoized) {
            this.keysByLinkage.set(resourceIdObject, { data, key });
        }

        return key;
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
            metaNumber = this.getNumberIn(this.metaNumbersByObjectJson, createMetaKey(meta));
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
