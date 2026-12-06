/**
 * `offshoot tree check drift`: no shared file is an OLD version of the stem's,
 * which is what a merge resolved "ours" leaves behind. Ported from
 * template-svelte's `web/test/check-stem-drift.test.ts`.
 */

import {afterEach, describe, expect, it} from 'vitest';
import {
	applyOmissions,
	check,
	cleanupTreeDirs,
	commit,
	fanoutConfig,
	git,
	gitTry,
	scratch,
	write,
} from './tree-helpers.js';

afterEach(cleanupTreeDirs);

const drift = (dir: string, refs: string[] = []) => check(dir, 'drift', refs);

describe('offshoot tree check drift', () => {
	it('fails on a file a merge kept at the stem OLD version, naming it', async () => {
		const dir = scratch({'menu.svelte': 'v1\n', 'other.ts': 'a\n'});
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'menu.svelte': 'v2, with a new entry\n'}, 'stem: menu v2');
		git(dir, ['checkout', '-q', 'child']);
		commit(dir, {'game.ts': 'mine\n'}, 'child: its own game');
		git(dir, ['merge', '-q', '--no-ff', '-s', 'ours', 'stem', '-m', 'merge']);

		const {status, output} = await drift(dir, ['stem']);

		expect(status, output).toBe(1);
		expect(output).toContain('menu.svelte');
		expect(output).toContain('stem: menu v2');
		expect(output, 'a file the child added is not shared').not.toContain(
			'game.ts',
		);
		expect(output, 'a file equal to the stem is not drift').not.toContain(
			'other.ts',
		);
	});

	it('passes a file the child modified into a version of its own', async () => {
		const dir = scratch({'config.ts': 'stem\n', 'same.ts': 'same\n'});
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'config.ts': 'stem, later\n'}, 'stem: config later');
		git(dir, ['checkout', '-q', 'child']);
		git(dir, ['merge', '-q', '--no-ff', 'stem', '-m', 'merge']);
		commit(dir, {'config.ts': 'the child, on purpose\n'}, 'child: its config');

		const {status, output} = await drift(dir, ['stem']);

		expect(status, output).toBe(0);
		expect(output).toContain('1 shared file(s) differ');
	});

	it('passes a file the repo is merely BEHIND on, which the next merge brings', async () => {
		const dir = scratch({'menu.svelte': 'v1\n'});
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'menu.svelte': 'v2\n'}, 'stem: menu v2, not merged yet');
		git(dir, ['checkout', '-q', 'child']);

		const {status, output} = await drift(dir, ['stem']);

		expect(status, output).toBe(0);
		expect(output).toContain('1 of them only behind it');
	});

	it('finds the drift during a merge, from MERGE_HEAD, with no ref given', async () => {
		const dir = scratch({'fixture.ts': 'v1\n'});
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'fixture.ts': 'v2\n'}, 'stem: fixture v2');
		git(dir, ['checkout', '-q', 'child']);
		commit(dir, {'fixture.ts': 'mine\n'}, 'child: its fixture');
		gitTry(dir, ['merge', '-q', 'stem']);
		write(dir, {'fixture.ts': 'v1\n'});
		git(dir, ['add', 'fixture.ts']);

		const {status, output} = await drift(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('fixture.ts');
		expect(output).toContain('MERGE_HEAD');
	});

	it('is run by apply-omissions during a merge, which then fails', async () => {
		const dir = scratch({'menu.svelte': 'v1\n'});
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'menu.svelte': 'v2\n'}, 'stem: menu v2');
		git(dir, ['checkout', '-q', 'child']);
		git(dir, ['merge', '-q', '--no-commit', '-s', 'ours', 'stem']);

		const {status, output} = await applyOmissions(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('menu.svelte');
	});

	it('with two stems, reports a file left at an old version of either', async () => {
		const dir = scratch({'menu.svelte': 'v1\n', 'b.ts': 'b\n'});
		git(dir, ['checkout', '-q', '-b', 'other', 'stem']);
		commit(dir, {'b.ts': 'the other stem\n'}, 'other: its b');
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'menu.svelte': 'v2\n'}, 'stem: menu v2');
		git(dir, ['checkout', '-q', 'child']);
		git(dir, ['merge', '-q', '--no-ff', 'other', '-m', 'merge other']);
		git(dir, ['merge', '-q', '--no-ff', '-s', 'ours', 'stem', '-m', 'merge']);

		const {status, output} = await drift(dir, ['stem', 'other']);

		expect(status, output).toBe(1);
		expect(output).toContain('menu.svelte');
		expect(output, "other's b is the other stem's own").not.toContain('b.ts');
	});

	it('reads its stem from the offshoot config', async () => {
		const dir = scratch({'menu.svelte': 'v1\n'});
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'menu.svelte': 'v2\n'}, 'stem: menu v2');
		git(dir, ['checkout', '-q', 'child']);
		git(dir, ['merge', '-q', '--no-ff', '-s', 'ours', 'stem', '-m', 'merge']);
		git(dir, ['update-ref', 'refs/remotes/stem/main', 'stem']);
		fanoutConfig(dir, {stem: 'github:example/parent', branches: {main: {}}});

		const {status, output} = await drift(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('menu.svelte');
	});

	it('checks nothing at the root', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		fanoutConfig(dir, {stem: null});

		const {status, output} = await drift(dir);

		expect(status, output).toBe(2);
		expect(output).toContain('root');
	});

	it('refuses with no merge, no ref and no config, rather than passing', async () => {
		const dir = scratch({'a.ts': 'a\n'});

		const {status, output} = await drift(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('nothing to compare against');
	});

	it('refuses a ref that IS this commit', async () => {
		const dir = scratch({'a.ts': 'a\n'});

		const {status, output} = await drift(dir, ['HEAD']);

		expect(status, output).toBe(1);
		expect(output).toContain('IS this commit');
	});

	it('skips a path still in conflict, and refuses a stem with no tracked files', async () => {
		const dir = scratch({'menu.svelte': 'v1\n'});
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'menu.svelte': 'v2\n'}, 'stem: menu v2');
		git(dir, ['checkout', '-q', 'child']);
		commit(dir, {'menu.svelte': 'mine\n'}, 'child: its menu');
		expect(gitTry(dir, ['merge', '-q', 'stem'])).not.toBe(0);

		const merging = await drift(dir);
		expect(merging.status, merging.output).toBe(0);
		expect(merging.output).not.toContain('menu.svelte');
		git(dir, ['merge', '--abort']);

		const empty = git(dir, ['hash-object', '-t', 'tree', '/dev/null']);
		const made = git(dir, ['commit-tree', empty, '-p', 'stem', '-m', 'empty']);
		git(dir, ['update-ref', 'refs/heads/empty', made]);
		const refused = await drift(dir, ['empty']);
		expect(refused.status, refused.output).toBe(1);
		expect(refused.output).toContain('no tracked files');
	});
});
