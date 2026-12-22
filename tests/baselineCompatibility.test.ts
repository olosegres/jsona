/**
 * Every difference from what 1.14.0 gave an application is listed: every input of the corpus goes through the published 1.14.0
 * (`jsona-baseline` in devDependencies) and through both builds of this checkout. Any difference fails, unless `intendedChanges`
 * lists it with the reason and the exact new outcome (2.0's own changes included). Attacks as such: untrustedInput.test.ts,
 * prototypePollution.test.ts.
 */
import { after, before, describe, it } from 'node:test';
import { expect } from 'chai';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as baseline from 'jsona-baseline';
import { corpus, type TLibrary } from './compatibilityCorpus';
import { intendedChanges } from './intendedChanges';
import { buildAndLoadPublishedEntries } from './publishedBuilds.mjs';

/** What a build did with an input. An error counts as "threw" whatever its text, and logs are not compared. */
type TOutcome = { value: unknown } | 'threw';

const getOutcome = (name: string, library: TLibrary): TOutcome => {
    const { warn, error } = console;
    console.warn = console.error = () => {};
    try {
        return { value: corpus.get(name)(library) };
    } catch {
        return 'threw';
    } finally {
        Object.assign(console, { warn, error });
    }
};

describe(`the same results as 1.14.0 for ${corpus.size} inputs`, () => {
    let dir: string;
    const builds: Record<string, TLibrary> = {};

    before(async () => {
        dir = mkdtempSync(join(tmpdir(), 'jsona-compatibility-'));
        const { esm, cjs } = await buildAndLoadPublishedEntries(dir);
        Object.assign(builds, { ESM: esm, CommonJS: cjs });
    });

    after(() => {
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('intendedChanges names only inputs of the corpus', () => {
        expect(Object.keys(intendedChanges).filter((name) => !corpus.has(name))).to.deep.equal([]);
    });

    for (const name of corpus.keys()) {
        it(name, () => {
            const before = getOutcome(name, baseline);
            const change = intendedChanges[name];
            for (const [buildName, library] of Object.entries(builds)) {
                const now = getOutcome(name, library);
                if (!change) {
                    if (!isDeepStrictEqual(now, before)) expect(now, `${buildName} differs from 1.14.0`).to.deep.equal(before);
                    // chai ignores a difference in prototypes, isDeepStrictEqual does not
                    expect(isDeepStrictEqual(now, before), `${buildName} differs from 1.14.0`).to.equal(true);
                    continue;
                }
                expect(now, `${buildName}, intended: ${change.why}`).to.deep.equal(change.now);
                expect(isDeepStrictEqual(now, before), 'no longer differs from 1.14.0: remove it from intendedChanges').to.equal(false);
            }
        });
    }
});
