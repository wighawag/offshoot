/**
 * `offshoot tree fetch-stems` gives a CI checkout (one commit of one branch)
 * what the checks compare against. Ported from template-svelte's
 * `web/test/fetch-stems.test.ts`: a PARENT, the node's ORIGIN (a clone of the
 * parent with its own commit, an `offshoot` config branch and a second branch),
 * and a CI clone of the origin made the way `actions/checkout` makes one. The
 * config names the parent by a `file://` URL, standing in for
 * `github:owner/name`.
 */

import {mkdirSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {
	check,
	cleanupTreeDirs,
	commit,
	fanoutConfig,
	fetchStems,
	git,
	gitTry,
	tempBase,
	treeConfig,
} from './tree-helpers.js';

afterEach(cleanupTreeDirs);

const divergences = (dir: string) => check(dir, 'divergences');

function tree(stem: (parent: string) => unknown, checkout = 'main') {
	const base = tempBase('offshoot-fetch-stems-');
	const parent = join(base, 'parent');
	const origin = join(base, 'origin');
	const ci = join(base, 'ci');

	mkdirSync(parent);
	git(parent, ['init', '-q', '-b', 'main', '.']);
	commit(parent, {'a.ts': 'a\n', 'b.ts': 'b\n'}, 'parent: init');

	git(base, ['clone', '-q', parent, origin]);
	commit(
		origin,
		{
			'offshoot.config.json': treeConfig(['divergences']),
			'a.ts': 'mine\n',
			'.offshoot-divergences': 'a.ts  the node needs its a\n',
		},
		'node: its a',
	);
	git(origin, ['checkout', '-q', '-b', 'with/extra']);
	commit(
		origin,
		{
			'b.ts': 'extra\n',
			'.offshoot-divergences':
				'a.ts  the node needs its a\n[with/extra]\nb.ts  the extra needs its b\n',
		},
		'extra: its b',
	);
	// a pull request from a fork into main: its merge commit is on no branch
	git(origin, ['checkout', '-q', '-b', 'fork', 'main']);
	commit(origin, {'own.ts': 'new\n'}, 'fork: a file of its own');
	git(origin, ['checkout', '-q', 'main']);
	git(origin, [
		'merge',
		'-q',
		'--no-ff',
		'-m',
		'Merge pull request #1',
		'fork',
	]);
	git(origin, ['update-ref', 'refs/pull/1/merge', 'HEAD']);
	git(origin, ['reset', '-q', '--hard', 'HEAD^']);
	git(origin, ['branch', '-q', '-D', 'fork']);
	fanoutConfig(origin, {
		stem: stem(parent),
		branches: {main: {}, 'with/extra': {stem: 'main'}},
	});
	git(origin, ['remote', 'remove', 'origin']);

	git(base, [
		'clone',
		'-q',
		'--depth',
		'1',
		'--single-branch',
		'--branch',
		checkout,
		`file://${origin}`,
		ci,
	]);
	return {parent, origin, ci};
}

describe('offshoot tree fetch-stems', () => {
	it('turns a CI checkout the divergence check refuses into one it passes', async () => {
		const {ci} = tree((parent) => `file://${parent}`);

		const before = await divergences(ci);
		expect(before.status, before.output).toBe(1);
		expect(before.output).toContain('offshoot tree fetch-stems');

		const fetched = await fetchStems(ci);
		expect(fetched.status, fetched.output).toBe(0);
		expect(git(ci, ['rev-parse', '--is-shallow-repository'])).toBe('false');
		for (const ref of [
			'refs/remotes/origin/offshoot',
			'refs/remotes/origin/with/extra',
			'refs/remotes/stem/main',
		]) {
			expect(git(ci, ['rev-parse', '--verify', '-q', ref])).not.toBe('');
		}

		const after = await divergences(ci);
		expect(after.status, after.output).toBe(0);
	});

	it('fetches the parent from the `stem` remote when the clone has one', async () => {
		const {ci, parent} = tree(() => 'github:nobody/not-fetched');
		git(ci, ['remote', 'add', 'stem', parent]);

		const fetched = await fetchStems(ci);

		expect(fetched.status, fetched.output).toBe(0);
		expect(fetched.output).toContain('the stem remote');
		expect((await divergences(ci)).status).toBe(0);
	});

	it('fetches no parent for a node on an in-repo stem, and its check passes', async () => {
		const {ci, parent} = tree((p) => `file://${p}`, 'with/extra');
		rmSync(parent, {recursive: true, force: true});

		const fetched = await fetchStems(ci);

		expect(fetched.status, fetched.output).toBe(0);
		expect(fetched.output).toContain('no parent to fetch');
		const after = await divergences(ci);
		expect(after.status, after.output).toBe(0);
	});

	it("gives a pull request's merge commit, on no branch, what its check needs", async () => {
		const {ci, origin} = tree((p) => `file://${p}`);
		git(ci, [
			'fetch',
			'-q',
			'--depth',
			'1',
			`file://${origin}`,
			'+refs/pull/1/merge:refs/remotes/pull/1/merge',
		]);
		git(ci, ['checkout', '-q', '--detach', 'refs/remotes/pull/1/merge']);

		const fetched = await fetchStems(ci);
		expect(fetched.status, fetched.output).toBe(0);

		const after = await divergences(ci);
		expect(after.status, after.output).toBe(0);
	});

	it('fetches no parent at the root of the tree, and says so', async () => {
		const {ci} = tree(() => null);

		const fetched = await fetchStems(ci);

		expect(fetched.status, fetched.output).toBe(0);
		expect(fetched.output).toContain('no parent');
		expect(
			gitTry(ci, ['rev-parse', '--verify', '-q', 'refs/remotes/stem/main']),
		).not.toBe(0);
	});

	it('stops on a parent it cannot fetch, with git saying why', async () => {
		const {ci, parent} = tree((p) => `file://${p}`);
		rmSync(parent, {recursive: true, force: true});

		const fetched = await fetchStems(ci);

		expect(fetched.status, fetched.output).toBe(1);
		expect(fetched.output).toContain('failed');
	});

	it('does nothing in a project with no tree section, and says so', async () => {
		const {ci} = tree((p) => `file://${p}`);
		git(ci, ['rm', '-q', 'offshoot.config.json']);
		git(ci, ['commit', '-qm', 'a scaffolded project has no tree section']);

		const fetched = await fetchStems(ci);

		expect(fetched.status, fetched.output).toBe(2);
		expect(fetched.output).toContain('tree');
		expect(git(ci, ['rev-parse', '--is-shallow-repository'])).toBe('true');
	});
});
