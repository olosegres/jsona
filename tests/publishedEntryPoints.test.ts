/**
 * The published package as applications load it. It ships two separately compiled builds (ESM `import`, CommonJS
 * `require`), so an application can hand Jsona from one build a mapper created by the other: repeated-model work must still
 * count that mapper's case conversion (same-build accounting: tests/untrustedInput.test.ts › "repeated mapping and model
 * identity"). And everything an application needs to customize Jsona (the types, defineRelationGetter, the model property
 * names) must be importable from the root and, as before 1.13.0, from `jsona/lib/*`, in TypeScript under each module resolution
 * and in Node.
 */
import { after, before, describe, it } from 'node:test';
import { expect } from 'chai';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { buildAndLoadPublishedEntries, importFile, unpackPackage } from './publishedBuilds.mjs';
import type { TJsonaModel } from '../src/JsonaTypes';

/** One published build's exports; both builds export what src/index.ts does. */
type TEntry = typeof import('../src');
const BUILD_NAMES = ['ESM', 'CommonJS'] as const;

let dir: string;
let builds: [TEntry, TEntry];

before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jsona-entry-points-'));
    const { esm, cjs } = await buildAndLoadPublishedEntries(dir);
    builds = [esm, cjs];
});

after(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('deserialize with a mapper from the other published build', () => {
    const item = { type: 'item', id: '1' };
    const nested = { outer: { values: Array(32).fill(0) } };
    /** One included item reached through two linkages; distinct linkage meta forces a second model of it. */
    const list = (payload: object, distinct: boolean) => ({
        data: { type: 'list', id: '1', relationships: { items: { data: [item, distinct ? { ...item, meta: { n: 1 } } : item] } } },
        included: [{ ...item, ...payload }],
    });
    const cases = [
        ['nested attributes', { attributes: nested }, true, {}],
        ['meta without attributes or relationships', { meta: nested }, false, { camelizeMeta: true }],
    ] as const;

    for (const [jsonaBuild, mapperBuild] of [[0, 1], [1, 0]] as const) {
        describe(`Jsona from ${BUILD_NAMES[jsonaBuild]}, SwitchCaseJsonMapper from ${BUILD_NAMES[mapperBuild]}`, () => {
            /** Hardly any work allowed, so missing accounting cannot allocate a large graph here. */
            const deserialize = (mapperOptions: object, body: ReturnType<typeof list>) =>
                new builds[jsonaBuild].Jsona({ jsonPropertiesMapper: new builds[mapperBuild].SwitchCaseJsonMapper(mapperOptions) })
                    .deserialize(body, { repeatedModelsWorkLimit: 16 });

            for (const [label, payload, distinct, mapperOptions] of cases) {
                it(`charges for converting ${label} before mapping another copy`, () => {
                    expect(() => deserialize(mapperOptions, list(payload, distinct))).to.throw(Error, /repeated models exceed the work limit/);
                });
            }

            it('does not charge for nested values the mapper passes through unconverted', () => {
                const model = deserialize({ camelizeAttributes: false, camelizeMeta: false }, list({ attributes: nested, meta: nested }, true)) as TJsonaModel;
                expect(model.items[0].outer).to.equal(model.items[1].outer);
            });
        });
    }
});

/** What a custom mapper needs at run time, by the specifiers applications use. */
const RUNTIME_IMPORTS = [
    ['jsona', 'defineRelationGetter'],
    ['jsona', 'RELATIONSHIP_NAMES_PROP'],
    ['jsona', 'NON_STANDARD_ATTRIBUTES_PROP'],
    ['jsona', 'NON_STANDARD_RELATIONSHIPS_PROP'],
    ['jsona', 'ReduxObjectDenormalizer'],
    ['jsona', 'DeserializeCache'],
    ['jsona/lib/simplePropertyMappers', 'defineRelationGetter'],
    ['jsona/lib/simplePropertyMappers', 'RELATIONSHIP_NAMES_PROP'],
    ['jsona/lib/simplePropertyMappers', 'NON_STANDARD_ATTRIBUTES_PROP'],
    ['jsona/lib/simplePropertyMappers.js', 'NON_STANDARD_RELATIONSHIPS_PROP'],
    ['jsona/lib/switchCasePropertyMappers', 'SwitchCaseJsonMapper'],
    ['jsona/lib/builders/ReduxObjectDenormalizer', 'default'],
    ['jsona/lib/builders/ReduxObjectDenormalizer.js', 'default'],
    ['jsona/lib/index.js', 'default'],
    ['jsona/lib/cache', 'DeserializeCache'],
] as const;

/** A consumer written as the README's "Customize" section asks: its own mapper typed with the public interfaces. */
const createConsumerSource = (specifiers: { root: string, types: string, mappers: string }) => `
import { Jsona, JsonPropertiesMapper } from '${specifiers.root}';
import type {
    IJsonPropertiesMapper, IModelPropertiesMapper, IDeserializeCache, TJsonApiBody, TJsonaModel, TJsonaRelationshipBuild, TJsonaRelationships,
    TJsonaFieldsRemap, TJsonaNonStandardRelationships, JsonPropertiesMapperOptionsType, ModelPropertiesMapperOptionsType,
} from '${specifiers.types}';
import { defineRelationGetter, RELATIONSHIP_NAMES_PROP, NON_STANDARD_ATTRIBUTES_PROP, NON_STANDARD_RELATIONSHIPS_PROP } from '${specifiers.mappers}';

export class LazyMapper extends JsonPropertiesMapper implements IJsonPropertiesMapper {
    setRelationships(model: TJsonaModel, relationships: TJsonaRelationships): void {
        for (const name of Object.keys(relationships)) {
            const buildRelation: TJsonaRelationshipBuild = () => ({ type: 'lazy', id: name });
            defineRelationGetter(model, name, buildRelation);
        }
        model[RELATIONSHIP_NAMES_PROP] = Object.keys(relationships);
    }
}
const fieldsRemap: TJsonaFieldsRemap = { attributes: { type: 'kind' }, relationships: { type: 'kindModel' } };
const mapperOptions: [JsonPropertiesMapperOptionsType, ModelPropertiesMapperOptionsType] = [{ fieldsRemap }, { fieldsRemap }];
export const remapped = new Jsona({ fieldsRemap: mapperOptions[0].fieldsRemap });
export const readAside = (model: TJsonaModel): [unknown, TJsonaNonStandardRelationships | undefined] =>
    [model[NON_STANDARD_ATTRIBUTES_PROP], model[NON_STANDARD_RELATIONSHIPS_PROP]];
export type TCustomizable = [IModelPropertiesMapper, IDeserializeCache];
export const body: TJsonApiBody = new Jsona({ jsonPropertiesMapper: new LazyMapper() }).serialize({ stuff: { type: 'a', id: '1' } });
// No annotation: the declaration emit must be able to name the inferred types (TS2742 / TS2883 otherwise).
export const createBody = () => new Jsona().serialize({ stuff: { type: 'a', id: '1' } });
export const createModels = () => new Jsona().deserialize(body);
`;

const ROOT_SPECIFIERS = { root: 'jsona', types: 'jsona', mappers: 'jsona' };
const DEEP_JS_SPECIFIERS = { root: 'jsona/lib/index.js', types: 'jsona/lib/JsonaTypes.js', mappers: 'jsona/lib/simplePropertyMappers.js' };
const DEEP_SPECIFIERS = { root: 'jsona', types: 'jsona/lib/JsonaTypes', mappers: 'jsona/lib/simplePropertyMappers' };

/** module + moduleResolution pairs; a `.mts` file is an ES module and a `.cts` file a CommonJS one under node16 / nodenext. */
const RESOLUTIONS = [
    ['bundler', ts.ModuleKind.ESNext, ts.ModuleResolutionKind.Bundler, ['.ts']],
    ['node16', ts.ModuleKind.Node16, ts.ModuleResolutionKind.Node16, ['.mts', '.cts']],
    ['nodenext', ts.ModuleKind.NodeNext, ts.ModuleResolutionKind.NodeNext, ['.mts', '.cts']],
    ['node10', ts.ModuleKind.CommonJS, ts.ModuleResolutionKind.Node10, ['.ts']],
] as const;

/** Every diagnostic of a strict program over the consumer, the package's own declarations included (no skipLibCheck). */
const getConsumerDiagnostics = (file: string, module: ts.ModuleKind, moduleResolution: ts.ModuleResolutionKind): string[] => {
    const program = ts.createProgram([file], {
        module,
        moduleResolution,
        target: ts.ScriptTarget.ES2020,
        lib: ['lib.es2020.d.ts'],
        types: [],
        strict: true,
        declaration: true,
        emitDeclarationOnly: true,
        skipLibCheck: false,
        noEmit: false,
        outDir: join(file, '..', 'out'),
    });
    return ts.getPreEmitDiagnostics(program).map((diagnostic) => {
        const where = diagnostic.file ? `${diagnostic.file.fileName.slice(dir.length)}: ` : '';
        return `${where}TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`;
    });
};

describe('public API importable from the published package', () => {
    /** An application folder with the packed tarball unpacked in node_modules/jsona, as npm installs it. */
    let appDir: string;

    before(() => {
        appDir = join(dir, 'app');
        unpackPackage(dir, join(appDir, 'node_modules', 'jsona'));
        writeFileSync(join(appDir, 'package.json'), JSON.stringify({ name: 'app', private: true }));
    });

    /** The module namespace an ES module in the application gets for `specifier`. */
    const importFromApp = async (specifier: string, probeName: string) => {
        const probe = join(appDir, `${probeName}.mjs`);
        writeFileSync(probe, `export * as entry from '${specifier}';\n`);
        return (await importFile(probe)).entry;
    };

    RUNTIME_IMPORTS.forEach(([specifier, name], index) => {
        it(`Node import and require load ${name} from ${specifier}`, async () => {
            expect((await importFromApp(specifier, `import${index}`))[name], 'import').to.not.equal(undefined);
            expect(createRequire(join(appDir, 'index.cjs'))(specifier)[name], 'require').to.not.equal(undefined);
        });
    });

    it('Node import and require resolve jsona/lib/JsonaTypes, which holds only types', async () => {
        const requireFromApp = createRequire(join(appDir, 'index.cjs'));
        expect(requireFromApp('jsona/lib/JsonaTypes')).to.deep.equal({});
        expect(Object.keys(await importFromApp('jsona/lib/JsonaTypes', 'importTypes'))).to.deep.equal([]);
    });

    it('package.json can be read, and names an ES module for React Native: older Metro does not resolve .cjs files', () => {
        const requireFromApp = createRequire(join(appDir, 'index.cjs'));
        const reactNativeEntry = requireFromApp('jsona/package.json')['react-native'];
        expect(reactNativeEntry).to.match(/\.js$/);
        expect(existsSync(join(appDir, 'node_modules', 'jsona', reactNativeEntry))).to.equal(true);
    });

    it('both builds export defineRelationGetter and the model property names from the root', () => {
        for (const build of builds) {
            expect(build.RELATIONSHIP_NAMES_PROP).to.equal('relationshipNames');
            expect(build.NON_STANDARD_ATTRIBUTES_PROP).to.equal('nonStandardAttributes');
            expect(build.NON_STANDARD_RELATIONSHIPS_PROP).to.equal('nonStandardRelationships');
            expect(build.defineRelationGetter).to.be.a('function');
        }
    });

    for (const [resolutionName, module, moduleResolution, extensions] of RESOLUTIONS) {
        for (const extension of extensions) {
            it(`TypeScript ${resolutionName}, a ${extension} file: a wrong use is an error, so the types are not any`, () => {
                const file = join(appDir, `wrongUse-${resolutionName}${extension}`);
                writeFileSync(file, "import { Jsona } from 'jsona';\nexport const wrong: number = new Jsona().serialize({ stuff: { type: 'a' } });\n");
                const diagnostics = getConsumerDiagnostics(file, module, moduleResolution);
                expect(diagnostics).to.have.length(1);
                expect(diagnostics[0]).to.include("TS2322 Type 'TJsonApiBody' is not assignable to type 'number'");
            });

            for (const [label, specifiers] of [['the root', ROOT_SPECIFIERS], ['jsona/lib/*', DEEP_SPECIFIERS], ['jsona/lib/*.js', DEEP_JS_SPECIFIERS]] as const) {
                it(`TypeScript ${resolutionName}, a ${extension} file: types, defineRelationGetter and Jsona from ${label}`, () => {
                    const caseDir = mkdtempSync(join(appDir, 'consumer-'));
                    const file = join(caseDir, `consumer${extension}`);
                    writeFileSync(file, createConsumerSource(specifiers));
                    expect(getConsumerDiagnostics(file, module, moduleResolution)).to.deep.equal([]);
                });
            }
        }
    }
});
