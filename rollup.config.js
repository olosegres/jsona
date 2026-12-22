import typescript from '@rollup/plugin-typescript';

// JsonaTypes holds only types, so nothing imports it at run time: an entry of its own keeps `jsona/lib/JsonaTypes` loadable.
const INPUT = ['src/index.ts', 'src/JsonaTypes.ts'];

/** Rollup warns that the JsonaTypes chunk is empty, which is intended. */
const onwarn = (warning, warn) => {
	if (warning.code !== 'EMPTY_BUNDLE') warn(warning);
};

/**
 * A `.d.cts` copy of every `.d.ts`. In a `"type": "module"` package TypeScript (node16 / nodenext) reads `.d.ts` as an ES module's
 * types and refuses to `require` it from a CommonJS file.
 */
const commonJsDeclarations = () => ({
	name: 'commonjs-declarations',
	generateBundle(_options, bundle) {
		for (const { fileName, source } of Object.values(bundle)) {
			if (!fileName.endsWith('.d.ts')) continue;
			this.emitFile({
				type: 'asset',
				fileName: fileName.replace(/\.d\.ts$/, '.d.cts'),
				source: source.toString().replace(/((?:from |import\()['"]\.{1,2}\/[^'"]+)\.js(?=['"])/g, '$1.cjs')
			});
		}
	}
});

/** @type {import('rollup').RollupOptions} */
const ESM_CONFIG = {
	input: INPUT,
	onwarn,
	output: {
		dir: 'lib',
		entryFileNames: '[name].js',
		preserveModules: true,
		preserveModulesRoot: 'src',
		format: 'esm',
		sourcemap: true
	},
	plugins: [
		typescript({
			declaration: true,
			declarationDir: 'lib',
			include: ['src/**/*'],
			exclude: ['**/*.{test,spec}.{ts,js}']
		}),
		commonJsDeclarations()
	]
};

/** @type {import('rollup').RollupOptions} */
const CJS_CONFIG = {
	input: INPUT,
	onwarn,
	output: {
		dir: 'lib',
		entryFileNames: '[name].cjs',
		preserveModules: true,
		preserveModulesRoot: 'src',
		format: 'commonjs',
		exports: 'named',
		sourcemap: true
	},
	plugins: [
		typescript({
			declaration: false,
			include: ['src/**/*'],
			exclude: ['**/*.{test,spec}.{ts,js}']
		})
	]
};

export default [ESM_CONFIG, CJS_CONFIG];
