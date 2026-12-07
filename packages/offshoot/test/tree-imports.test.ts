/**
 * `offshoot tree check imports`: every import under the configured roots names
 * a file that exists. Ported from template-commit-reveal's
 * `scripts/dangling-imports.mjs` and its test: two cascades out of that
 * template broke a game through hunks that merged CLEANLY (a deleted component
 * still imported; files arriving with imports of a directory the game had
 * replaced), which no conflict and no `git status` shows.
 */

import {rmSync, symlinkSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach, describe, expect, it} from 'vitest';
import {
	check,
	cleanupTreeDirs,
	commit,
	git,
	tempBase,
	treeConfig,
	write,
} from './tree-helpers.js';

afterEach(cleanupTreeDirs);

const TYPESCRIPT = resolve(
	fileURLToPath(new URL('.', import.meta.url)),
	'..',
	'node_modules',
	'typescript',
);

const IMPORTS = {imports: {package: 'web', roots: ['src', 'test', 'e2e']}};

/** A node with a `web` package whose own TypeScript the check uses. */
function node(files: Record<string, string>, withTypescript = true): string {
	const dir = tempBase('offshoot-imports-');
	git(dir, ['init', '-q', '.']);
	commit(
		dir,
		{
			'offshoot.config.json': treeConfig(['imports'], IMPORTS),
			'web/package.json': JSON.stringify({
				imports: {'#lib': './src/lib/index.js', '#lib/*': './src/lib/*'},
			}),
			'.gitignore': 'node_modules\n',
			...files,
		},
		'init',
	);
	if (withTypescript) {
		write(dir, {'web/node_modules/.keep': ''});
		symlinkSync(TYPESCRIPT, join(dir, 'web/node_modules/typescript'));
	}
	return dir;
}

describe('offshoot tree check imports', () => {
	it('reports both shapes of the cascade defect, and only them', async () => {
		const dir = node({
			'web/src/lib/thing/here.ts': 'export const a = 1;\n',
			'web/src/lib/index.ts': 'export const lib = 1;\n',
			'web/src/arrived.ts':
				"import {x} from '#lib/a-game-this-repo-replaced/commit-reveal';\nexport const b = x;\n",
			'web/src/stranded.ts':
				"import {a} from './lib/thing/here';\nimport {lib} from '#lib';\n" +
				"export const load = () => import('#lib/game/render/pixi/PixiCanvas.svelte');\n" +
				'export const c = a + lib;\n',
			'web/src/Comp.svelte':
				"<script lang=\"ts\">\n\timport {a} from './lib/thing/here.js';\n\timport Gone from './Gone.svelte';\n</script>\n<p>{a}</p>\n",
			'web/test/fixture.test.ts':
				"// data, not an import: from './nowhere'\nconst s = \"import x from './nowhere'\";\nexport {s};\n",
			'web/src/routes/+page.ts':
				"import type {PageLoad} from './$types';\nimport {page} from '$app/state';\nimport {z} from 'some-package';\nexport const load: PageLoad = () => ({page, z});\n",
		});

		const {status, output} = await check(dir, 'imports');

		expect(status, output).toBe(1);
		expect(output).toContain('#lib/a-game-this-repo-replaced/commit-reveal');
		expect(output).toContain('#lib/game/render/pixi/PixiCanvas.svelte');
		expect(output).toContain('./Gone.svelte');
		expect(output).toContain('3 imports');
		expect(output).not.toContain('nowhere');
		expect(output).not.toContain('$types');
		expect(output).not.toContain('some-package');
	});

	it('passes a tree whose imports all resolve, saying how many files it read', async () => {
		const dir = node({
			'web/src/lib/index.ts': "export * from './util.js';\n",
			'web/src/lib/util.ts': 'export const u = 1;\n',
			'web/test/u.test.ts': "import {u} from '#lib';\nexport {u};\n",
		});

		const {status, output} = await check(dir, 'imports');

		expect(status, output).toBe(0);
		expect(output).toContain('3 file(s)');
	});

	it('reads a Vite query as no part of the path', async () => {
		const dir = node({
			'web/src/lib/index.ts': 'export const lib = 1;\n',
			'web/src/lib/assets/press.md': '# press\n',
			'web/src/lib/assets/logo.png': 'png',
			'web/src/page.ts':
				"import press from '#lib/assets/press.md?raw';\n" +
				"import logo from './lib/assets/logo.png?url';\n" +
				"import big from '#lib/assets/logo.png?enhanced&w=200';\n" +
				"import gone from './lib/assets/gone.png?url';\n" +
				'export const all = [press, logo, big, gone];\n',
		});

		const {status, output} = await check(dir, 'imports');

		expect(status, output).toBe(1);
		expect(output).toContain('./lib/assets/gone.png?url');
		expect(output).toContain('1 import ');
		expect(output).not.toContain('press.md');
		expect(output).not.toContain('logo.png');
	});

	it('reads a missing file git ignores as generated output, not a dangling import', async () => {
		// A file a build step writes (rocketh-playground's editor declarations):
		// absent whenever the tests run before a build, and never committed.
		const dir = node({
			'web/.gitignore': 'src/lib/out/\n*.gen.ts\n',
			'web/src/lib/index.ts': 'export const lib = 1;\n',
			'web/src/worker.ts':
				"import url from './lib/out/declarations.json?url';\n" +
				"import {g} from './made.gen';\n" +
				"import gone from './lib/kept/gone.json?url';\n" +
				'export const all = [url, g, gone];\n',
		});

		const {status, output} = await check(dir, 'imports');

		expect(status, output).toBe(1);
		expect(output).toContain('./lib/kept/gone.json?url');
		expect(output).toContain('1 import ');
		expect(output).not.toContain('declarations.json');
		expect(output).not.toContain('made.gen');
	});

	it('asks git about a named file as written, and reports a force-added file deleted from disk', async () => {
		const dir = node({
			'web/.gitignore': '*.js\nsrc/lib/out/\n',
			'web/src/lib/index.ts': 'export const lib = 1;\n',
			'web/src/page.ts':
				"import {a} from './gone.ts';\n" +
				"import {c} from './gone-too.js';\n" +
				"import {b} from './lib/out/kept.ts';\n" +
				'export const all = [a, b, c];\n',
		});
		write(dir, {'web/src/lib/out/kept.ts': 'export const b = 1;\n'});
		git(dir, ['add', '-f', 'web/src/lib/out/kept.ts']);
		git(dir, ['commit', '-q', '-m', 'kept']);
		rmSync(join(dir, 'web/src/lib/out/kept.ts'));

		const {status, output} = await check(dir, 'imports');

		expect(status, output).toBe(1);
		expect(output).toContain('./gone.ts');
		expect(output).toContain('./lib/out/kept.ts');
		// `./gone-too.js` may mean a `gone-too.ts` git does not ignore.
		expect(output).toContain('./gone-too.js');
		expect(output).toContain('3 imports ');
	});

	it('reports an undeclared `#` import', async () => {
		const dir = node({
			'web/src/a.ts': "import {x} from '#ui/button';\nexport {x};\n",
		});

		const {status, output} = await check(dir, 'imports');

		expect(status, output).toBe(1);
		expect(output).toContain('#ui/button');
	});

	it("fails when the package's TypeScript cannot be found, rather than guessing", async () => {
		const dir = node({'web/src/a.ts': 'export const a = 1;\n'}, false);

		const {status, output} = await check(dir, 'imports');

		expect(status, output).toBe(1);
		expect(output).toContain('typescript');
	});

	it('fails when no root exists, since it would read nothing', async () => {
		const dir = node({'web/lib/a.ts': 'export const a = 1;\n'});

		const {status, output} = await check(dir, 'imports');

		expect(status, output).toBe(1);
		expect(output).toContain('no file');
	});
});
