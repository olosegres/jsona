import Jsona from './Jsona.js';
import ModelsSerializer from './builders/ModelsSerializer.js';
import JsonDeserializer from './builders/JsonDeserializer.js';
import {ModelPropertiesMapper, JsonPropertiesMapper, defineRelationGetter, RELATIONSHIP_NAMES_PROP} from './simplePropertyMappers.js';
import {SwitchCaseModelMapper, SwitchCaseJsonMapper} from './switchCasePropertyMappers.js';

// Not `export type *`: declarations with it need TypeScript 5 in the application.
export * from './JsonaTypes.js';

export {
    Jsona,
    ModelsSerializer,
    JsonDeserializer,
    ModelPropertiesMapper,
    JsonPropertiesMapper,
    SwitchCaseModelMapper,
    SwitchCaseJsonMapper,
    defineRelationGetter,
    RELATIONSHIP_NAMES_PROP,
};

export default Jsona;
