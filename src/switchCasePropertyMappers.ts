import {
    IModelPropertiesMapper,
    IJsonPropertiesMapper,
    TAnyKeyValueObject,
    TJsonaModel,
    SwitchCaseModelMapperOptionsType,
    SwitchCaseJsonMapperOptionsType,
} from './JsonaTypes.js';
import {
    ModelPropertiesMapper,
    JsonPropertiesMapper,
} from './simplePropertyMappers.js';
import {
    checkIsPrototypeSetterKey,
    isPlainObject
} from './utils.js';

export class SwitchCaseModelMapper extends ModelPropertiesMapper implements IModelPropertiesMapper {

    switchAttributes: boolean;
    switchRelationships: boolean;
    switchType: boolean;
    switchChar: string;
    regex: RegExp;

    constructor(options?: SwitchCaseModelMapperOptionsType) {
        super(options);

        const {
            switchAttributes = true,
            switchRelationships = true,
            switchType = true,
            switchChar = '-',
        } = options || {};

        this.switchAttributes = switchAttributes;
        this.switchRelationships = switchRelationships;
        this.switchType = switchType;
        this.switchChar = switchChar;
        this.regex = new RegExp(/([a-z][A-Z0-9])/g);
    }

    getType(model: TJsonaModel) {
        const type = super.getType(model);

        if (!this.switchType || !type) {
            return type;
        }

        return this.convertFromCamelCaseString(type);
    }

    protected toWireAttributeName(modelName: string): string {
        return this.switchAttributes ? this.convertFromCamelCaseString(modelName) : modelName;
    }

    protected toWireAttributeValue(value: unknown): unknown {
        return this.switchAttributes ? this.convertFromCamelCase(value) : value;
    }

    // Only the relationship names change case: the values are the related models themselves, which the serializer reads again
    // (their relationshipNames, relationships and nested includes) through this same mapper.
    protected toWireRelationshipName(modelName: string): string {
        return this.switchRelationships ? this.convertFromCamelCaseString(modelName) : modelName;
    }

    private convertFromCamelCase(stuff: unknown) {
        if (Array.isArray(stuff)) {
            return stuff.map(item => this.convertFromCamelCase(item));
        }
        
        if(isPlainObject(stuff)) {
            const converted = {};
            Object.entries(stuff).forEach(([propName, value]) => {
                const kebabName = this.convertFromCamelCaseString(propName);
                if (!checkIsPrototypeSetterKey(kebabName)) {
                    converted[kebabName] = this.convertFromCamelCase(value);
                }
            })
            return converted;
        }

        return stuff;
    }

    private convertFromCamelCaseString(camelCaseString: string) {
        return camelCaseString.replace(this.regex, g => g[0] + this.switchChar + g[1].toLowerCase());
    }
}

/** How many converted names SwitchCaseJsonMapper remembers: an API's field names, many times over. */
const CONVERTED_NAMES_LIMIT = 10000;

/**
 * Only names up to this length are remembered, so the memory holds at most 640000 characters across all the bodies a server reads.
 * A longer name is converted each time, and the deserializer's work limit charges it by its length.
 */
const REMEMBERED_NAME_LENGTH = 64;

export class SwitchCaseJsonMapper extends JsonPropertiesMapper implements IJsonPropertiesMapper {

    camelizeAttributes: boolean;
    camelizeRelationships: boolean;
    camelizeType: boolean;
    camelizeMeta: boolean;
    switchChar: string;
    regex: RegExp;
    /** Names already converted: converting them again is most of the work of a resource built many times. */
    protected camelCaseNames = new Map<string, string>();

    constructor(options?: SwitchCaseJsonMapperOptionsType) {
        super(options);

        const {
            camelizeAttributes = true,
            camelizeRelationships = true,
            camelizeType = true,
            camelizeMeta = false,
            switchChar = '-'
        } = options || {};

        this.camelizeAttributes = camelizeAttributes;
        this.camelizeRelationships = camelizeRelationships;
        this.camelizeType = camelizeType;
        this.camelizeMeta = camelizeMeta;
        this.switchChar = switchChar;
        this.regex = new RegExp(`${this.switchChar}([a-z0-9])`, 'g');
    }

    protected getBuiltInMethods(): JsonPropertiesMapper {
        return SwitchCaseJsonMapper.prototype;
    }

    createModel(type: string): TJsonaModel {
        // an API may send no type, or a number
        if (!this.camelizeType || typeof type !== 'string') {
            return {type};
        }

        const camelizedType = this.convertToCamelCaseString(type);
        return {type: camelizedType};
    }

    protected toModelAttributeName(jsonName: string): string {
        return this.camelizeAttributes ? this.convertToCamelCaseString(jsonName) : jsonName;
    }

    protected toModelAttributeValue(value: unknown): unknown {
        return this.camelizeAttributes ? this.convertToCamelCase(value) : value;
    }

    protected toModelRelationshipName(jsonName: string): string {
        return this.camelizeRelationships ? this.convertToCamelCaseString(jsonName) : jsonName;
    }

    setMeta(model: TJsonaModel, meta: TAnyKeyValueObject) {
        if (!this.camelizeMeta) {
            return super.setMeta(model, meta);
        }

        model.meta = this.convertToCamelCase(meta);
    }

    private convertToCamelCase(stuff: unknown) {
        if (Array.isArray(stuff)) {
            return stuff.map(item => this.convertToCamelCase(item));
        }
        
        if(isPlainObject(stuff)) {
            const converted = {};
            Object.entries(stuff).forEach(([propName, value]) => {
                const camelName = this.convertToCamelCaseString(propName);
                // "__proto__" from parsed JSON: assigned, it would replace the converted object's prototype.
                if (!checkIsPrototypeSetterKey(camelName)) {
                    converted[camelName] = this.convertToCamelCase(value);
                }
            });
            return converted;
        }

        return stuff;
    }

    convertToCamelCaseString(notCamelCaseString: string) {
        let camelCaseString = this.camelCaseNames.get(notCamelCaseString);

        if (camelCaseString === undefined) {
            // names come from input: the map is emptied rather than left to grow with every body a server reads
            if (this.camelCaseNames.size >= CONVERTED_NAMES_LIMIT) {
                this.camelCaseNames.clear();
            }
            camelCaseString = notCamelCaseString.replace(this.regex, g => g[1].toUpperCase());
            if (notCamelCaseString.length <= REMEMBERED_NAME_LENGTH) {
                this.camelCaseNames.set(notCamelCaseString, camelCaseString);
            }
        }

        return camelCaseString;
    }
}
