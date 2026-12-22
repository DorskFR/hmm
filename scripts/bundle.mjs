import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { relative } from 'node:path';
import { build } from 'esbuild';
import svelte from 'esbuild-svelte';

const shared = {
	bundle: true,
	format: 'iife',
	target: 'es2022',
	platform: 'browser',
	conditions: ['svelte', 'browser'],
	mainFields: ['svelte', 'browser', 'module', 'main'],
	legalComments: 'none',
	minify: true,
	logLevel: 'info',
	define: { 'import.meta.env.DEV': 'false' },
};

await build({
	...shared,
	entryPoints: ['demo/main.ts'],
	outdir: 'demo/build',
	loader: { '.woff2': 'file' },
	plugins: [svelte({ compilerOptions: { css: 'external' } })],
});

const tokens = await build({
	entryPoints: [createRequire(import.meta.url).resolve('@dorsk/tsumikit/styles/variables.css')],
	bundle: true,
	minify: true,
	write: false,
	logLevel: 'warning',
});

const scoped = `${tokens.outputFiles[0].text
	.replaceAll(':root', ':where([data-hmm])')
	.replace(
		/\[data-theme=([^\]]+)\]/g,
		':where([data-theme=$1]) [data-hmm]',
	)}${await readFile('standalone/scope.css', 'utf8')}`;
const FAKE_CSS = /\.esbuild-svelte-fake-css$/;
const EMPTY = 'hmm-empty';

/** `used`: the component files whose styles to keep. esbuild drops unused components, not their CSS. */
const standalone = (styles, used) =>
	build({
		...shared,
		entryPoints: ['standalone/entry.ts'],
		outfile: 'dist/standalone/hmm.js',
		globalName: 'Hmm',
		write: false,
		metafile: true,
		plugins: [
			{
				name: 'hmm-styles',
				setup(b) {
					b.onResolve({ filter: /^hmm:styles$/ }, () => ({
						path: 'styles',
						namespace: 'hmm-styles',
					}));
					b.onLoad({ filter: /.*/, namespace: 'hmm-styles' }, () => ({
						contents: JSON.stringify(styles),
						loader: 'json',
					}));
					b.onResolve({ filter: FAKE_CSS }, ({ path }) =>
						used && !used.has(relative('.', path.replace(FAKE_CSS, '.svelte')))
							? { path, namespace: EMPTY }
							: undefined,
					);
					b.onLoad({ filter: /.*/, namespace: EMPTY }, () => ({ contents: '', loader: 'css' }));
				},
			},
			svelte({ compilerOptions: { css: 'external' } }),
		],
	});
const output = (built, extension) =>
	built.outputFiles.find((file) => file.path.endsWith(extension)).text;

const none = { scoped: '', components: '' };
const { outputs } = (await standalone(none)).metafile;
const script = Object.entries(outputs).find(([path]) => path.endsWith('.js'))[1];
const used = new Set(
	Object.keys(script.inputs).filter((path) => script.inputs[path].bytesInOutput > 0),
);
const components = output(await standalone(none, used), '.css');
await mkdir('dist/standalone', { recursive: true });
await writeFile('dist/standalone/scoped.css', scoped);
await writeFile('dist/standalone/hmm.css', `${scoped}${components}:where(html){--hmm-styles:1}`);
await writeFile(
	'dist/standalone/hmm.js',
	output(await standalone({ scoped, components }, used), '.js'),
);
