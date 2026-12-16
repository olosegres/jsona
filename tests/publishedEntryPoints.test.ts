/**
 * The package publishes two separately compiled builds (ESM `import`, CommonJS `require`), so an
 * application can hand Jsona from one build a mapper created by the other. Repeated-model work must
 * still count that mapper's case conversion. Same-build accounting: tests/untrustedInput.test.ts ›
 * "repeated mapping and model identity".
 */
import { after, before, describe, it } from 'node:test';
import { expect } from 'chai';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAndLoadPublishedEntries } from './publishedBuilds.mjs';
import type { TJsonaModel } from '../src/JsonaTypes';

/** One published build's exports; both builds export what src/index.ts does. */
type TEntry = typeof import('../src');
const BUILD_NAMES = ['ESM', 'CommonJS'] as const;

describe('deserialize with a mapper from the other published build', () => {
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
            /** Only 16 units of the budget left, so missing accounting cannot allocate a large graph here. */
            const createJsona = (mapperOptions: object) => {
                const { Jsona, JsonDeserializer } = builds[jsonaBuild];
                const { SwitchCaseJsonMapper } = builds[mapperBuild];
                class AlmostSpent extends JsonDeserializer {
                    protected repeatedModelsWork = 1000000 - 16;
                }
                return new Jsona({ JsonDeserializer: AlmostSpent, jsonPropertiesMapper: new SwitchCaseJsonMapper(mapperOptions) });
            };

            for (const [label, payload, distinct, mapperOptions] of cases) {
                it(`charges for converting ${label} before mapping another copy`, () => {
                    expect(() => createJsona(mapperOptions).deserialize(list(payload, distinct))).to.throw(Error, /repeated models exceed the work limit/);
                });
            }

            it('does not charge for nested values the mapper passes through unconverted', () => {
                const jsona = createJsona({ camelizeAttributes: false, camelizeMeta: false });
                const model = jsona.deserialize(list({ attributes: nested, meta: nested }, true)) as TJsonaModel;
                expect(model.items[0].outer).to.equal(model.items[1].outer);
            });
        });
    }
});
