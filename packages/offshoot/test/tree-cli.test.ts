/**
 * `offshoot tree` from the command line: the exit codes a node's thin test and
 * its CI read (0 done, 1 failed, 2 nothing done and why), the stems from
 * `OFFSHOOT_STEM_REFS`, and every check at once.
 */

import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach, describe, expect, it} from 'vitest';
import {
	cleanupTreeDirs,
	commit,
	fanoutConfig,
	git,
	scratch,
	treeConfig,
} from './tree-helpers.js';

afterEach(cleanupTreeDirs);

const CLI = resolve(
	dirname(fileURLToPath(import.meta.url)),
	'..',
	'dist',
	'cli.js',
);

function offshoot(
	dir: string,
	args: string[],
	stemRefs = '',
): {status: number | null; output: string} {
	const done = spawnSync('node', [CLI, 'tree', ...args], {
		cwd: dir,
		encoding: 'utf8',
		env: {...process.env, OFFSHOOT_STEM_REFS: stemRefs, NO_COLOR: '1'},
	});
	return {status: done.status, output: `${done.stdout}${done.stderr}`};
}

describe('offshoot tree (the command line)', () => {
	it('is built', () => {
		expect(existsSync(CLI), 'run `pnpm build` first').toBe(true);
	});

	it('runs every configured check with no name, and passes a clean node', () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(
			dir,
			{'a.ts': 'mine\n', '.offshoot-divergences': 'a.ts  ours\n'},
			'child: a',
		);

		const {status, output} = offshoot(dir, ['check'], 'stem');

		expect(status, output).toBe(0);
		expect(output).toContain('omissions');
		expect(output).toContain('divergences');
		expect(output).toContain('drift');
		expect(output).not.toContain('\x1b[');
	});

	it('fails when one check fails, and still runs the others', () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {'a.ts': 'mine\n', '.offshoot-divergences': '# none\n'}, 'a');

		const {status, output} = offshoot(dir, ['check'], 'stem');

		expect(status, output).toBe(1);
		expect(output).toContain('a.ts');
		expect(output).toContain('drift');
	});

	it('passes a ref on the command line to a named check', () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {'a.ts': 'mine\n', '.offshoot-divergences': '# none\n'}, 'a');

		expect(offshoot(dir, ['check', 'divergences', 'stem']).status).toBe(1);
		expect(offshoot(dir, ['check', 'drift', 'stem']).status).toBe(0);
	});

	it('exits 2 at the root, where nothing is compared', () => {
		const dir = scratch({'a.ts': 'a\n'});
		fanoutConfig(dir, {stem: null});

		const {status, output} = offshoot(dir, ['check']);

		expect(status, output).toBe(2);
	});

	it('exits 2 in a project with no tree section, for every verb', () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {'offshoot.config.json': '{"sourceName": "x"}\n'}, 'no tree');

		for (const args of [['check'], ['check', 'drift'], ['apply-omissions']]) {
			const {status, output} = offshoot(dir, args, 'stem');
			expect(status, `${args.join(' ')}: ${output}`).toBe(2);
			expect(output).toContain('no `tree` section');
		}
		git(dir, ['rm', '-q', 'offshoot.config.json']);
		expect(offshoot(dir, ['check'], 'stem').status).toBe(2);
	});

	it('exits 2 for a check the config does not list', () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {'offshoot.config.json': treeConfig(['omissions'])}, 'cfg');

		const {status, output} = offshoot(dir, ['check', 'drift'], 'stem');

		expect(status, output).toBe(2);
		expect(output).toContain('not in');
	});

	it('refuses an unknown check, and an unknown verb', () => {
		const dir = scratch({'a.ts': 'a\n'});

		expect(offshoot(dir, ['check', 'nonsense']).status).toBe(1);
		expect(offshoot(dir, ['nonsense']).status).toBe(1);
	});

	it('refuses a config naming an unknown check', () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(
			dir,
			{'offshoot.config.json': JSON.stringify({tree: {checks: ['nope']}})},
			'cfg',
		);

		const {status, output} = offshoot(dir, ['check'], 'stem');

		expect(status, output).toBe(1);
		expect(output).toContain('nope');
	});

	it('takes a ref with no check name as a stem for every check', () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {'a.ts': 'mine\n', '.offshoot-divergences': '# none\n'}, 'a');

		const {status, output} = offshoot(dir, ['check', 'stem']);

		expect(status, output).toBe(1);
		expect(output).toContain('a.ts');
		expect(output).not.toContain('neither a check');
	});
});
