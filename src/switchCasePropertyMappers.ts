import {
    IModelPropertiesMapper,
    IJsonPropertiesMapper,
    TAnyKeyValueObject,
    TJsonaModel, TJsonaRelationships,
    SwitchCaseModelMapperOptionsType,
    SwitchCaseJsonMapperOptionsType,
} from './JsonaTypes.js';
import {
    ModelPropertiesMapper, 
    JsonPropertiesMapper,
    RELATIONSHIP_NAMES_PROP,
} from './simplePropertyMappers.js';
import {
    checkIsPrototypeSetterKey,
    checkIsSafeKey,
    isPlainObject
} from './utils.js';

export class SwitchCaseModelMapper extends ModelPropertiesMapper implements IModelPropertiesMapper {

    switchAttributes: boolean;
    switchRelationships: boolean;
    switchType: boolean;
    switchChar: string;
    regex: RegExp;

    constructor(options?: SwitchCaseModelMapperOptionsType) {
        super();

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

    getAttributes(model: TJsonaModel) {
        const camelCasedAttributes = super.getAttributes(model);

        if (!this.switchAttributes || !camelCasedAttributes) {
            return camelCasedAttributes;
        }

        return this.convertFromCamelCase(camelCasedAttributes);
    }

    getRelationships(model: TJsonaModel) {
        const camelCasedRelationships = super.getRelationships(model);

        if (!this.switchRelationships || !camelCasedRelationships) {
            return camelCasedRelationships;
        }

        // Only the relationship names change case: the values are the related models themselves, which the serializer reads
        // again (their relationshipNames, relationships and nested includes) through this same mapper.
        const kebabCasedRelationships: TJsonaRelationships = {};
        Object.keys(camelCasedRelationships).forEach((camelName) => {
            const kebabName = this.convertFromCamelCaseString(camelName);
            if (checkIsSafeKey(kebabName)) {
                kebabCasedRelationships[kebabName] = camelCasedRelationships[camelName];
            }
        });

        return kebabCasedRelationships;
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
        super();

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

    createModel(type: string): TJsonaModel {
        // an API may send no type, or a number
        if (!this.camelizeType || typeof type !== 'string') {
            return {type};
        }

        const camelizedType = this.convertToCamelCaseString(type);
        return {type: camelizedType};
    }

    setAttributes(model: TJsonaModel, attributes: TAnyKeyValueObject) {
        if (!this.camelizeAttributes) {
            return super.setAttributes(model, attributes);
        }

        if (!isPlainObject(attributes)) {
            // The filtered writer of the base mapper: whatever the conversion returns, "__proto__" is never assigned to the model.
            return super.setAttributes(model, this.convertToCamelCase(attributes));
        }

        // Converted straight onto the model, with the base mapper's filter: a resource built many times copies its fields only once
        // each time. "__proto__" would replace the model's prototype; relationshipNames is the mapper's own list.
        for (const name of Object.keys(attributes)) {
            const camelName = this.convertToCamelCaseString(name);
            if (!checkIsPrototypeSetterKey(camelName) && camelName !== RELATIONSHIP_NAMES_PROP) {
                model[camelName] = this.convertToCamelCase(attributes[name]);
            }
        }
    }

    setMeta(model: TJsonaModel, meta: TAnyKeyValueObject) {
        if (!this.camelizeMeta) {
            return super.setMeta(model, meta);
        }

        model.meta = this.convertToCamelCase(meta);
    }

    setRelationships(model: TJsonaModel, relationships: TJsonaRelationships) {
        // call super.setRelationships first, just for not to copy paste setRelationships logic
        super.setRelationships(model, relationships);

        if (!this.camelizeRelationships) {
            return;
        }

        // then change the case of the relationships set just now; names listed in relationshipNames by anything else (an attribute
        // of the same name, say) are left alone
        const relationshipNames = model[RELATIONSHIP_NAMES_PROP];
        // Avoid rescanning the entire list for every converted name on wide resources.
        const positions = new Map<string, number>();
        relationshipNames.forEach((name, index) => positions.set(name, index));
        Object.keys(relationships).filter(checkIsSafeKey).forEach((kebabName) => {
            const camelName = this.convertToCamelCaseString(kebabName);
            // "relationship-names" stays as is: renamed, it would replace the list of relationship names
            if (camelName === kebabName || checkIsPrototypeSetterKey(camelName) || camelName === RELATIONSHIP_NAMES_PROP) {
                return;
            }
            model[camelName] = model[kebabName];
            delete model[kebabName];
            const nameIndex = positions.get(kebabName);
            if (nameIndex !== undefined) {
                relationshipNames[nameIndex] = camelName;
                positions.set(camelName, Math.min(nameIndex, positions.get(camelName) ?? nameIndex));
            }
        });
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
