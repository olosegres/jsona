import {
    IDeserializeCache, TJsonaModel, TJsonApiData, TResourceIdObj
} from './JsonaTypes.js';
import { checkHasMembersToBuild, createLookupObject, createMetaKey, createResourceKey } from './utils.js';


type TPlainLinkageKey = Pick<TJsonApiData, 'type' | 'id'> & { key: string };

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
    protected plainLinkageKeys = new WeakMap<TJsonApiData, TPlainLinkageKey>();

    getCachedModel(data:TJsonApiData, resourceIdObject: TResourceIdObj) {
        const entityKey = this.createCacheKey(data, resourceIdObject);
        return this.cachedModels[entityKey] || null;
    }

    handleModel(model: TJsonaModel, data: TJsonApiData, resourceIdObject: TResourceIdObj) {
        if (!checkHasMembersToBuild(data)) {
            return;
        }

        const entityKey = this.createCacheKey(data, resourceIdObject);

        if (entityKey) {
            this.cachedModels[entityKey] = model;
        }
    }

    /**
     * The numbers before the first "|" say which of the three forms the key has and, for two resource keys, where the first one ends:
     * no type, id or meta can run into the next part and read as another resource's key. It is built for every linkage of a body, so it
     * stays short: a linkage to the resource's own type and id does not repeat them.
     */
    createCacheKey(data, resourceIdObject?: TResourceIdObj) {
        // resourceIdObject.meta sets to model in simplePropertyMappers.ts, so it should be used here too
        // cache in this case probably will be redundant
        if (!data.id || !data.type) {
            return;
        }

        const isSameIdentity = Boolean(resourceIdObject) && resourceIdObject.type === data.type && resourceIdObject.id === data.id;

        if (isSameIdentity && !data.meta && !resourceIdObject.meta && checkHasMembersToBuild(data) && typeof data.id !== 'object') {
            return this.getPlainLinkageKey(data);
        }

        const resourceKey = createResourceKey(data.type, data.id);
        const metaNumber = this.getMetaNumber(data.meta);

        if (!resourceIdObject) {
            return `${metaNumber}|${resourceKey}`;
        }

        const linkageMetaNumber = this.getMetaNumber(resourceIdObject.meta);
        const linkageKey = isSameIdentity ? resourceKey : createResourceKey(resourceIdObject.type, resourceIdObject.id);

        return linkageKey === resourceKey
            ? `${metaNumber},${linkageMetaNumber}|${resourceKey}`
            : `${metaNumber},${linkageMetaNumber},${resourceKey.length}|${resourceKey}${linkageKey}`;
    }

    /**
     * The key of a linkage without meta to a resource without meta, by far the most common one. Remembered per resource object: a
     * string built anew for each linkage must be hashed again, which took most of the time of reading a body with many linkages. The
     * type and id are compared, so a resource object changed since gets its new key;
     * an id that is an object is never remembered, as it may change in place and still compare equal.
     * Not for a resource without attributes and relationships: it is a new object for each linkage.
     */
    protected getPlainLinkageKey(data: TJsonApiData): string {
        let plainKey = this.plainLinkageKeys.get(data);

        if (!plainKey || plainKey.type !== data.type || plainKey.id !== data.id) {
            plainKey = { type: data.type, id: data.id, key: `0,0|${createResourceKey(data.type, data.id)}` };
            this.plainLinkageKeys.set(data, plainKey);
        }

        return plainKey.key;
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
