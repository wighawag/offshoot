/**
 * `offshoot tree apply-omissions` does what `.offshoot-omissions` says, and
 * ONLY what it says. Ported from template-svelte's
 * `web/test/apply-omissions.test.ts`, whose two defects are why: a directory
 * entry aborted the run half way (`git rm` without `-r`), and a `*` entry,
 * read by `git rm` as a pathspec, deleted the whole working tree and printed a
 * green tick. Entries are validated as literal paths inside the repo before
 * anything is removed.
 */

import {existsSync, mkdirSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {
	applyOmissions,
	cleanupTreeDirs,
	commit,
	git,
	gitTry,
	tempBase,
	treeConfig,
} from './tree-helpers.js';

afterEach(cleanupTreeDirs);

function scratch(list: string, files: string[]): string {
	const dir = tempBase('offshoot-apply-omissions-');
	git(dir, ['init', '-q', '.']);
	const content: Record<string, string> = {
		'offshoot.config.json': treeConfig(),
		'.offshoot-omissions': list,
	};
	for (const file of files) content[file] = 'content\n';
	commit(dir, content, 'init');
	return dir;
}

describe('offshoot tree apply-omissions', () => {
	it('drops a DIRECTORY entry, and keeps going afterwards', async () => {
		const dir = scratch('game/\nlater.txt\n', [
			'game/render.ts',
			'game/nested/deep.ts',
			'later.txt',
		]);

		const {status, output} = await applyOmissions(dir);

		expect(status, output).toBe(0);
		expect(existsSync(join(dir, 'game'))).toBe(false);
		expect(existsSync(join(dir, 'later.txt'))).toBe(false);
		expect(output).toContain('Dropped 2 path(s)');
	});

	it('drops a directory that is present but untracked, which is what a merge leaves', async () => {
		const dir = scratch('game/\n', []);
		mkdirSync(join(dir, 'game'), {recursive: true});
		writeFileSync(join(dir, 'game', 'arrived.ts'), 'content\n');

		const {status, output} = await applyOmissions(dir);

		expect(status, output).toBe(0);
		expect(existsSync(join(dir, 'game'))).toBe(false);
	});

	it('refuses a pattern, and removes nothing at all', async () => {
		const dir = scratch('*\n', ['keep.txt', 'src/keep.ts']);

		const {status, output} = await applyOmissions(dir);

		expect(status).toBe(1);
		expect(output).toContain('never a pattern');
		expect(existsSync(join(dir, 'keep.txt'))).toBe(true);
		expect(existsSync(join(dir, 'src/keep.ts'))).toBe(true);
	});

	it('refuses a path that points outside the repo, and one that is absolute', async () => {
		for (const entry of [
			'../outside.txt',
			'/etc/passwd',
			'a/../../x',
			'-rf',
			'./',
			'./.',
			'.//',
			'a//b',
			'.git',
			'.git/config',
			'.GIT/',
			':x',
			'a?b',
			'a[b]',
		]) {
			const dir = scratch(`${entry}\n`, ['keep.txt']);
			const {status, output} = await applyOmissions(dir);
			expect(status, `${entry} should be refused: ${output}`).toBe(1);
			expect(output).toContain('Nothing has been removed');
			expect(existsSync(join(dir, 'keep.txt'))).toBe(true);
		}
	});

	it('refuses the whole list when ONE entry is bad, before removing any of it', async () => {
		const dir = scratch('doomed.txt\n*\n', ['doomed.txt', 'keep.txt']);

		const {status} = await applyOmissions(dir);

		expect(status).toBe(1);
		expect(existsSync(join(dir, 'doomed.txt'))).toBe(true);
	});

	it('says so and changes nothing when every listed path is already absent', async () => {
		const dir = scratch('gone.txt  # a reason\nalso/gone/\n', ['keep.txt']);

		const {status, output} = await applyOmissions(dir);

		expect(status, output).toBe(0);
		expect(output).toContain('Nothing to drop');
		expect(output).toContain('Not in a merge');
		expect(existsSync(join(dir, 'keep.txt'))).toBe(true);
	});

	it('fails with no list to apply', async () => {
		const dir = scratch('# nothing\n', []);
		git(dir, ['rm', '-q', '.offshoot-omissions']);

		const {status, output} = await applyOmissions(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('.offshoot-omissions');
	});

	it('does nothing in a project with no tree section', async () => {
		const dir = scratch('keep.txt\n', ['keep.txt']);
		git(dir, ['rm', '-q', 'offshoot.config.json']);

		const {status, output} = await applyOmissions(dir);

		expect(status, output).toBe(2);
		expect(existsSync(join(dir, 'keep.txt'))).toBe(true);
	});

	it('resolves a modify/delete conflict by keeping the deletion, then checks the merge', async () => {
		const dir = scratch('# nothing\n', ['a.ts', 'b.ts']);
		git(dir, ['branch', '-q', '-m', 'stem']);
		git(dir, ['checkout', '-q', '-b', 'child']);
		git(dir, ['rm', '-q', 'a.ts']);
		commit(dir, {'.offshoot-omissions': 'a.ts  # not ours\n'}, 'child: drop a');
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'a.ts': 'later\n'}, 'stem: a later');
		git(dir, ['checkout', '-q', 'child']);
		// the conflict: deleted by us, modified by them
		expect(gitTry(dir, ['merge', '-q', 'stem'])).not.toBe(0);

		const {status, output} = await applyOmissions(dir);

		expect(status, output).toBe(0);
		expect(existsSync(join(dir, 'a.ts'))).toBe(false);
		expect(output).toContain('covers all 1 path(s)');
		expect(output).toContain('Now commit the merge');
	});

	it('refuses an entry under a symbolic link that leads outside the repo', async () => {
		const outside = tempBase('offshoot-outside-');
		writeFileSync(join(outside, 'precious.txt'), 'keep\n');
		const dir = scratch('link/precious.txt\n', ['keep.txt']);
		symlinkSync(outside, join(dir, 'link'));
		git(dir, ['add', 'link']);
		git(dir, ['commit', '-qm', 'a link out']);

		const {status, output} = await applyOmissions(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('symbolic link');
		expect(existsSync(join(outside, 'precious.txt'))).toBe(true);
	});

	it('removes a listed symbolic link itself, never what it leads to, even written as a directory', async () => {
		const outside = tempBase('offshoot-outside-');
		writeFileSync(join(outside, 'precious.txt'), 'keep\n');
		const dir = scratch('link/\n', ['keep.txt']);
		symlinkSync(outside, join(dir, 'link'));
		git(dir, ['add', 'link']);
		git(dir, ['commit', '-qm', 'a link out']);

		const {status, output} = await applyOmissions(dir);

		expect(status, output).toBe(0);
		expect(existsSync(join(dir, 'link'))).toBe(false);
		expect(existsSync(join(outside, 'precious.txt'))).toBe(true);
	});

	it('fails a merge that drops a stem file nobody listed', async () => {
		const dir = scratch('# nothing\n', ['a.ts', 'b.ts']);
		git(dir, ['branch', '-q', '-m', 'stem']);
		git(dir, ['checkout', '-q', '-b', 'child']);
		git(dir, ['rm', '-q', 'a.ts']);
		git(dir, ['commit', '-qm', 'child: drops a, unlisted']);
		git(dir, ['checkout', '-q', 'stem']);
		commit(dir, {'a.ts': 'later\n'}, 'stem: a later');
		git(dir, ['checkout', '-q', 'child']);
		expect(gitTry(dir, ['merge', '-q', 'stem'])).not.toBe(0);
		git(dir, ['rm', '-q', 'a.ts']);

		const {status, output} = await applyOmissions(dir);

		expect(status, output).toBe(1);
		expect(output).toContain('a.ts');
		expect(output).toContain('before committing the merge');
	});
});
