/**
 * `offshoot tree check omissions`: the two halves template-svelte kept apart,
 * `web/test/offshoot-omissions.test.ts` (every listed path is still absent,
 * offline) and `scripts/check-omissions.mjs` (every path the node dropped from
 * its stem is listed, which needs the stem).
 */

import {afterEach, describe, expect, it} from 'vitest';
import {
	check,
	cleanupTreeDirs,
	commit,
	fanoutConfig,
	git,
	scratch,
} from './tree-helpers.js';

afterEach(cleanupTreeDirs);

const LIST = '.offshoot-omissions';
const omissions = (dir: string, refs: string[] = [], stemRefs = '') =>
	check(dir, 'omissions', refs, stemRefs);

function dropped(dir: string, paths: string[], list: string): void {
	git(dir, ['rm', '-q', '-r', ...paths]);
	commit(dir, {[LIST]: list}, 'child: drops some');
}

describe('offshoot tree check omissions', () => {
	it('passes when every dropped path is listed, saying how many', async () => {
		const dir = scratch({
			'a.ts': 'a\n',
			'game/x.ts': 'x\n',
			'game/y.ts': 'y\n',
		});
		dropped(dir, ['a.ts', 'game'], 'a.ts  # not ours\ngame  # our own game\n');

		const {status, output} = await omissions(dir, ['stem']);

		expect(status, output).toBe(0);
		expect(output).toContain('covers all 3 path(s)');
	});

	it('fails on a dropped path nobody listed, naming only it', async () => {
		const dir = scratch({'a.ts': 'a\n', 'b.ts': 'b\n', 'c.ts': 'c\n'});
		dropped(dir, ['a.ts', 'b.ts'], 'a.ts\n');

		const {status, output} = await omissions(dir, ['stem']);

		expect(status, output).toBe(1);
		expect(output).toContain('b.ts');
		expect(output).not.toContain('c.ts');
	});

	it('does not count a path the stem added since the last merge', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {'own.ts': 'mine\n'}, 'child: its own');
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'new.ts': 'new\n'}, 'stem: a new file');
		git(dir, ['checkout', '-q', 'child']);

		const {status, output} = await omissions(dir, ['stem']);

		expect(status, output).toBe(0);
		expect(output).toContain('covers all 0 path(s)');
	});

	it('fails offline on a listed path that is back, with no stem at all', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {[LIST]: 'a.ts  # not ours\n'}, 'child: lists a, keeps it');

		const {status, output} = await omissions(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('exist again');
		expect(output).toContain('a.ts');
	});

	it('fails where the list itself is missing', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		git(dir, ['rm', '-q', LIST]);
		git(dir, ['commit', '-qm', 'no list']);

		const {status, output} = await omissions(dir, ['stem']);

		expect(status, output).toBe(1);
		expect(output).toContain(`no ${LIST}`);
	});

	it('checks a merge in progress against MERGE_HEAD, reading the index', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'a.ts': 'a, later\n'}, 'stem: a later');
		git(dir, ['checkout', '-q', 'child']);
		git(dir, ['rm', '-q', 'a.ts']);
		git(dir, ['commit', '-qm', 'child: drops a, unlisted']);
		// modify/delete: resolved by keeping the deletion
		git(dir, ['merge', '-q', '--no-commit', '--no-ff', '-s', 'ours', 'stem']);

		const {status, output} = await omissions(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('a.ts');
		expect(output).toContain('MERGE_HEAD');
	});

	it('reads its stems from the offshoot config, as the divergence check does', async () => {
		const dir = scratch({'a.ts': 'a\n', 'b.ts': 'b\n'});
		git(dir, ['update-ref', 'refs/remotes/stem/main', 'stem']);
		fanoutConfig(dir, {stem: 'github:example/parent', branches: {main: {}}});
		dropped(dir, ['b.ts'], '# nothing\n');

		const {status, output} = await omissions(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('b.ts');
	});

	it('checks nothing at the root, whose list is empty', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		fanoutConfig(dir, {stem: null});

		const {status, output} = await omissions(dir);

		expect(status, output).toBe(2);
		expect(output).toContain('root');
	});

	it('refuses a list entry at the root', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		fanoutConfig(dir, {stem: null});
		commit(dir, {[LIST]: 'gone.ts  # nothing above to omit from\n'}, 'list');

		const {status, output} = await omissions(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('root');
	});

	it('refuses with no stem to compare against, naming fetch-stems', async () => {
		const dir = scratch({'a.ts': 'a\n'});

		const {status, output} = await omissions(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('offshoot tree fetch-stems');
	});

	it('refuses a ref that IS this commit', async () => {
		const dir = scratch({'a.ts': 'a\n'});

		const {status, output} = await omissions(dir, ['HEAD']);

		expect(status, output).toBe(1);
		expect(output).toContain('IS this commit');
	});

	it('takes a directory entry with a trailing slash as covering what is under it', async () => {
		const dir = scratch({'game/x.ts': 'x\n', 'game/y/z.ts': 'z\n'});
		dropped(dir, ['game'], 'game/  # our own game\n');

		const {status, output} = await omissions(dir, ['stem']);

		expect(status, output).toBe(0);
		expect(output).toContain('covers all 2 path(s)');
	});

	it('refuses a stem with no tracked files', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		const empty = git(dir, ['hash-object', '-t', 'tree', '/dev/null']);
		const made = git(dir, ['commit-tree', empty, '-p', 'stem', '-m', 'empty']);
		git(dir, ['update-ref', 'refs/heads/empty', made]);

		const {status, output} = await omissions(dir, ['empty']);

		expect(status, output).toBe(1);
		expect(output).toContain('no tracked files');
	});
});
