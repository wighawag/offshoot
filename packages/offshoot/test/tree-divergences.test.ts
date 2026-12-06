/**
 * `offshoot tree check divergences` says which shared files this node modifies
 * without a reason, and which reasons outlived their modification. Ported from
 * template-svelte's `web/test/check-divergences.test.ts`, whose script it
 * replaces: a check wrong in one direction fails a verify for nothing, wrong in
 * the other passes forever, so both directions are asserted.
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

const LIST = '.offshoot-divergences';

const divergences = (dir: string, refs: string[] = [], stemRefs = '') =>
	check(dir, 'divergences', refs, stemRefs);

describe('offshoot tree check divergences', () => {
	it('passes when every modified shared file is listed with its reason, saying how many', async () => {
		const dir = scratch({'a.ts': 'a\n', 'b.ts': 'b\n'});
		commit(
			dir,
			{
				'a.ts': 'mine\n',
				'own.ts': 'new\n',
				[LIST]: 'a.ts  the child needs its a\n',
			},
			'child: its a',
		);

		const {status, output} = await divergences(dir, ['stem']);

		expect(status, output).toBe(0);
		expect(output).toContain('1 shared file(s) differ');
	});

	it('fails on a modified shared file with no entry, naming only it', async () => {
		const dir = scratch({'a.ts': 'a\n', 'b.ts': 'b\n'});
		commit(
			dir,
			{'a.ts': 'mine\n', 'own.ts': 'new\n', [LIST]: '# nothing yet\n'},
			'child: its a',
		);

		const {status, output} = await divergences(dir, ['stem']);

		expect(status, output).toBe(1);
		expect(output).toContain('a.ts');
		expect(output, 'a file the child added is not shared').not.toContain(
			'own.ts',
		);
		expect(output, 'a file equal to the stem is not modified').not.toContain(
			'b.ts',
		);
	});

	it("fails on a listed file that is the stem's, and on one the stem does not have", async () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(
			dir,
			{
				'own.ts': 'new\n',
				[LIST]: 'a.ts  it used to differ\nown.ts  not a stem file\n',
			},
			'child: a stale list',
		);

		const {status, output} = await divergences(dir, ['stem']);

		expect(status, output).toBe(1);
		expect(output).toContain('a.ts');
		expect(output).toContain('own.ts');
		expect(output).toContain('do not differ');
	});

	it('fails on an entry without a reason, and on a path listed twice', async () => {
		const dir = scratch({'a.ts': 'a\n', 'b.ts': 'b\n'});
		commit(
			dir,
			{
				'a.ts': 'mine\n',
				'b.ts': 'mine\n',
				[LIST]: 'a.ts\nb.ts  one reason\nb.ts  another\n',
			},
			'child: a bad list',
		);

		const {status, output} = await divergences(dir, ['stem']);

		expect(status, output).toBe(1);
		expect(output).toContain('line 1: a.ts');
		expect(output).toContain('listed twice');
	});

	it('compares the working tree, so an edit fails before it is committed', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {[LIST]: '# nothing\n'}, 'child: list');
		write(dir, {'a.ts': 'edited, not committed\n'});

		const {status, output} = await divergences(dir, ['stem']);

		expect(status, output).toBe(1);
		expect(output).toContain('a.ts');
	});

	it('compares against the stem commit last merged, not the stem branch tip', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {[LIST]: '# nothing\n'}, 'child: list');
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'a.ts': 'the stem moved on\n'}, 'stem: a later');
		git(dir, ['checkout', '-q', 'child']);

		const {status, output} = await divergences(dir, ['stem']);

		expect(status, output).toBe(0);
	});

	it("does not check the entries of the stem's sections, only the last section's", async () => {
		const dir = scratch({'a.ts': 'a\n', 'b.ts': 'b\n'});
		commit(
			dir,
			{
				'b.ts': 'mine\n',
				[LIST]:
					'a.ts  the stem branch changed a\n[child]\nb.ts  the child changed b\n',
			},
			'child: its b',
		);

		const {status, output} = await divergences(dir, ['stem']);

		expect(status, output).toBe(0);
		expect(output).toContain('1 inherited');
	});

	it('takes a file one of two stems brought as theirs, and a file both lack as a divergence', async () => {
		const dir = scratch({'a.ts': 'a\n', 'b.ts': 'b\n', 'c.ts': 'c\n'});
		git(dir, ['checkout', '-q', '-b', 'other', 'stem']);
		commit(dir, {'b.ts': 'the other stem\n', 'o.ts': 'its own\n'}, 'other');
		git(dir, ['checkout', '-q', 'child']);
		git(dir, ['merge', '-q', '--no-ff', 'other', '-m', 'merge other']);
		commit(
			dir,
			{'c.ts': 'mine\n', [LIST]: 'c.ts  the integration needs it\n'},
			'child: its c',
		);

		const {status, output} = await divergences(dir, ['stem', 'other']);

		expect(status, output).toBe(0);
		expect(output).toContain('1 shared file(s) differ');
	});

	it('reads the stems from OFFSHOOT_STEM_REFS when no ref is given', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {'a.ts': 'mine\n', [LIST]: '# nothing\n'}, 'child: a');

		const {status, output} = await divergences(dir, [], 'stem');

		expect(status, output).toBe(1);
		expect(output).toContain('a.ts');
	});

	it("reads an in-repo node's stems from the offshoot config, naming the node by its marker", async () => {
		const dir = scratch({'a.ts': 'a\n', 'b.ts': 'b\n'});
		git(dir, ['branch', '-q', 'main', 'stem']);
		fanoutConfig(dir, {
			stem: 'github:example/parent',
			branches: {main: {}, 'with/x': {stem: 'main'}},
		});
		commit(dir, {'b.ts': 'mine\n', [LIST]: '[with/x]\n'}, 'with/x: its b');

		const {status, output} = await divergences(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('b.ts');
		expect(output).toContain('with/x');
	});

	it("reads a cross-repo node's stem from stemBranch on the stem remote", async () => {
		const dir = scratch({'a.ts': 'a\n'});
		git(dir, ['update-ref', 'refs/remotes/stem/variant', 'stem']);
		fanoutConfig(dir, {
			stem: 'github:example/parent',
			branches: {main: {stemBranch: 'variant'}},
		});
		commit(
			dir,
			{'a.ts': 'mine\n', [LIST]: 'a.ts  the game needs it\n'},
			'main: its a',
		);

		const {status, output} = await divergences(dir);

		expect(status, output).toBe(0);
		expect(output).toContain('stem/variant');
	});

	it('fails when its marker names a branch the config does not list', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		fanoutConfig(dir, {stem: 'github:example/parent', branches: {main: {}}});
		git(dir, ['update-ref', 'refs/remotes/stem/main', 'stem']);
		commit(dir, {[LIST]: '[integration]\n'}, 'a list from another repo');

		const {status, output} = await divergences(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('integration');
	});

	it("says a list that is its stem's byte for byte is not this node's, and checks nothing", async () => {
		const dir = scratch({'a.ts': 'a\n', [LIST]: 'z.ts  the stem changed z\n'});
		commit(dir, {'a.ts': 'mine\n'}, 'child: its a, no list of its own');

		const {status, output} = await divergences(dir, ['stem']);

		expect(status, output).toBe(2);
		expect(output).toContain('no list of its own');
	});

	it("says a list from the stem repo, naming one of ITS branches, is not this node's when it is the stem's byte for byte", async () => {
		const list = 'z.ts  the stem changed z\n[integration]\ny.ts  and y\n';
		const dir = scratch({'a.ts': 'a\n', [LIST]: list});
		git(dir, ['update-ref', 'refs/remotes/stem/integration', 'stem']);
		fanoutConfig(dir, {
			stem: 'github:example/parent',
			branches: {main: {stemBranch: 'integration'}},
		});
		commit(dir, {'a.ts': 'mine\n'}, 'child: its a, no list of its own');

		const {status, output} = await divergences(dir);

		expect(status, output).toBe(2);
		expect(output).toContain('no list of its own');
	});

	it('reads origin/offshoot when the local offshoot branch is an older version of it', async () => {
		const dir = scratch({'a.ts': 'a\n', 'b.ts': 'b\n'});
		git(dir, ['branch', '-q', 'main', 'stem']);
		const old = fanoutConfig(dir, {
			stem: 'github:example/parent',
			branches: {main: {}},
		});
		fanoutConfig(
			dir,
			{
				stem: 'github:example/parent',
				branches: {main: {}, 'with/x': {stem: 'main'}},
			},
			'refs/remotes/origin/offshoot',
			old,
		);
		commit(
			dir,
			{'b.ts': 'mine\n', [LIST]: '[with/x]\nb.ts  its b\n'},
			'with/x: its b',
		);

		const {status, output} = await divergences(dir);

		expect(status, output).toBe(0);
	});

	it('says there is nothing to check where there is no list', async () => {
		const dir = scratch({'a.ts': 'a\n'});

		const {status, output} = await divergences(dir, ['stem']);

		expect(status, output).toBe(2);
		expect(output).toContain(`no ${LIST}`);
	});

	it('refuses at the root when it holds a list, rather than passing', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		fanoutConfig(dir, {stem: null});
		commit(dir, {[LIST]: 'a.ts  the root has no stem\n'}, 'a list at the root');

		const {status, output} = await divergences(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('root');
	});

	it('refuses with no merge, no ref and no config, naming fetch-stems, rather than passing', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {[LIST]: '# nothing\n'}, 'child: list');

		const {status, output} = await divergences(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('nothing to compare against');
		expect(output).toContain('offshoot tree fetch-stems');
	});

	it('refuses a stem that is not here, naming fetch-stems', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		fanoutConfig(dir, {stem: 'github:example/parent', branches: {main: {}}});
		commit(dir, {[LIST]: '# nothing\n'}, 'child: list');

		const {status, output} = await divergences(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('stem/main');
		expect(output).toContain('offshoot tree fetch-stems');
	});

	it('refuses a ref that IS this commit', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {[LIST]: '# nothing\n'}, 'child: list');

		const {status, output} = await divergences(dir, ['HEAD']);

		expect(status, output).toBe(1);
		expect(output).toContain('IS this commit');
	});

	it('checks a merge in progress against MERGE_HEAD, and apply-omissions then fails', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {'a.ts': 'mine\n', [LIST]: 'a.ts  mine\n'}, 'child: a');
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'a.ts': 'mine\n'}, 'stem: takes the child version');
		git(dir, ['checkout', '-q', 'child']);
		git(dir, ['merge', '-q', '--no-commit', '--no-ff', 'stem']);

		const {status, output} = await divergences(dir);
		expect(status, output).toBe(1);
		expect(output).toContain('MERGE_HEAD');
		expect(output).toContain('do not differ');

		const applied = await applyOmissions(dir);
		expect(applied.status, applied.output).toBe(1);
		expect(applied.output).toContain('a.ts');
	});

	it('lets apply-omissions pass a merge at a node with no list of its own', async () => {
		const dir = scratch({'a.ts': 'a\n', [LIST]: 'z.ts  the stem changed z\n'});
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'b.ts': 'b\n'}, 'stem: b');
		git(dir, ['checkout', '-q', 'child']);
		git(dir, ['merge', '-q', '--no-commit', '--no-ff', 'stem']);

		const applied = await applyOmissions(dir);

		expect(applied.status, applied.output).toBe(0);
	});

	it('reads its list from the name the config gives', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(
			dir,
			{
				'offshoot.config.json': JSON.stringify({
					tree: {checks: ['divergences'], divergences: {list: 'DIVERGES'}},
				}),
				'a.ts': 'mine\n',
				DIVERGES: 'a.ts  ours\n',
			},
			'child: a list by another name',
		);
		// the config file itself now differs from the stem's: list it too
		commit(
			dir,
			{DIVERGES: 'a.ts  ours\noffshoot.config.json  its own list name\n'},
			'child: and its config',
		);

		const {status, output} = await divergences(dir, ['stem']);

		expect(status, output).toBe(0);
		expect(output).toContain('2 shared file(s) differ');
	});

	it('skips a path still in conflict, and reads a rename as a deletion and an addition', async () => {
		const dir = scratch({'a.ts': 'a\n', 'b.ts': 'b\nsame\nsame\nsame\n'});
		commit(dir, {'a.ts': 'mine\n', [LIST]: '# nothing\n'}, 'child: its a');
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'a.ts': 'theirs\n'}, 'stem: a later');
		git(dir, ['checkout', '-q', 'child']);
		expect(gitTry(dir, ['merge', '-q', 'stem'])).not.toBe(0);

		const merging = await divergences(dir);
		expect(merging.status, merging.output).toBe(0);
		expect(merging.output).toContain('0 shared file(s) differ');
		git(dir, ['merge', '--abort']);

		git(dir, ['mv', 'b.ts', 'c.ts']);
		commit(dir, {'a.ts': 'a\n'}, 'child: b renamed, a back');
		const renamed = await divergences(dir, ['stem']);
		// b.ts is gone (an omission, not a divergence) and c.ts is the node's own
		expect(renamed.status, renamed.output).toBe(0);
		expect(renamed.output).toContain('0 shared file(s) differ');
	});

	it('works in a worktree, whose .git is a file, during a merge', async () => {
		const dir = scratch({'a.ts': 'a\n'});
		commit(dir, {'a.ts': 'mine\n', [LIST]: 'a.ts  mine\n'}, 'child: a');
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'a.ts': 'mine\n'}, 'stem: takes the child version');
		const wt = `${dir}-wt`;
		git(dir, ['worktree', 'add', '-q', wt, 'child']);
		try {
			git(wt, ['merge', '-q', '--no-commit', '--no-ff', 'stem']);
			const {status, output} = await divergences(wt);
			expect(status, output).toBe(1);
			expect(output).toContain('MERGE_HEAD');
			expect(output).toContain('do not differ');
		} finally {
			git(dir, ['worktree', 'remove', '--force', wt]);
		}
	});
});
