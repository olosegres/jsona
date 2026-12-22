// Builds the package with its own rollup config in a scratch copy (the repo's `lib` stays untouched) and loads both
// published builds the way an application would: through the manifest's `import` and `require` entries.
// Plain ESM so it may use `import.meta` and `import()`, which the repo's ES2015 TypeScript target rejects.
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_DIR = fileURLToPath(new URL('..', import.meta.url));
/** @param {string} path */
export const importFile = (path) => import(pathToFileURL(path).href);

const BUILD_INPUTS = ['src', 'rollup.config.js', 'tsconfig.json', 'package.json'];

/** @param {string} dir an empty scratch directory */
export const buildAndLoadPublishedEntries = async (dir) => {
    for (const input of BUILD_INPUTS) cpSync(join(REPO_DIR, input), join(dir, input), { recursive: true });
    symlinkSync(join(REPO_DIR, 'node_modules'), join(dir, 'node_modules'), 'dir');
    execFileSync(process.execPath, [join(REPO_DIR, 'node_modules/rollup/dist/bin/rollup'), '--config', 'rollup.config.js', '--silent'], {
        cwd: dir,
        stdio: 'pipe',
    });

    const rootExports = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).exports['.'];
    const esm = await importFile(join(dir, rootExports.import.default));
    const cjs = createRequire(join(dir, 'package.json'))(join(dir, rootExports.require.default));
    return { esm, cjs };
};
