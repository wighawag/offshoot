/**
 * `offshoot tree apply-omissions`: re-drop every path `.offshoot-omissions`
 * lists. The one command for the conflict a deletion causes: when the stem
 * touches a file this node deleted, the cascade stops with "deleted by us,
 * modified by them", and the resolution is always that it stays deleted.
 *
 * THE WHOLE LIST IS VALIDATED BEFORE ANYTHING IS REMOVED. What follows is
 * `git rm -r` on strings read from a text file, inside a merge, where a
 * half-applied list leaves a tree matching neither side. An entry is a literal
 * path relative to the repo root: never absolute, never an option, never
 * outside the repo, never a pattern (to `git rm`, `*` is a pathspec meaning
 * every tracked path; one stray character once deleted a whole working tree
 * and printed a green tick).
 *
 * During a merge it then runs the node's configured checks against
 * `MERGE_HEAD` (the stem commit being merged, so the comparison is free): this
 * is the moment an unlisted deletion, a file kept at the stem's old version, a
 * modification with no reason, or a dangling import is made.
 */

import {existsSync, realpathSync, rmSync} from 'node:fs';
import {dirname, join, sep} from 'node:path';
import {gitTry} from '../git.js';
import type {Logger} from '../types.js';
import {
	type ResolvedTree,
	type TreeCode,
	mergeHead,
	omissionEntries,
	readText,
	report,
} from './common.js';

export function refusal(path: string): string | undefined {
	if (/^[/\-:]/.test(path))
		return 'an entry is a path relative to the repo root';
	if (/[*?[]/.test(path)) return 'an entry is a literal path, never a pattern';
	const parts = path.replace(/\/+$/, '').split('/');
	if (parts.some((part) => part === '' || part === '.' || part === '..')) {
		return 'an entry names one path inside the repo, never the repo itself or outside it';
	}
	if (parts.some((part) => part.toLowerCase() === '.git')) {
		return "an entry never names git's own files";
	}
	return undefined;
}

/** Whether the entry's directory, symlinks resolved, is inside the repo. */
function insideRepo(root: string, path: string): boolean {
	const realRoot = realpathSync(root);
	let dir = dirname(join(root, path));
	while (!existsSync(dir)) dir = dirname(dir);
	const real = realpathSync(dir);
	return real === realRoot || real.startsWith(`${realRoot}${sep}`);
}

export function applyOmissions(options: {
	root: string;
	tree: ResolvedTree;
	log: Logger;
	/** The configured checks, run during a merge; resolves to the worst code. */
	runChecks: () => Promise<TreeCode>;
}): Promise<TreeCode> | TreeCode {
	const {root, tree} = options;
	const out = report(options.log);
	const LIST = tree.omissionsList;

	const text = readText(root, LIST);
	if (text === undefined) {
		out.fail(`no ${LIST} at ${join(root, LIST)}`);
		return 1;
	}
	// No trailing slash: `rmSync` on `link/` would follow a symbolic link.
	const paths = omissionEntries(text).map((path) => path.replace(/\/+$/, ''));
	for (const path of paths) {
		const why =
			refusal(path) ??
			(insideRepo(root, path)
				? undefined
				: 'it lies under a symbolic link that leads outside the repo');
		if (why) {
			out.fail(`${LIST} names \`${path}\`, and ${why}.`);
			out.detail(
				'  Nothing has been removed. Fix the entry and run this again.',
			);
			return 1;
		}
	}

	let removed = 0;
	let absent = 0;
	for (const path of paths) {
		const tracked =
			gitTry(['ls-files', '--error-unmatch', '--', path], root).status === 0;
		if (!existsSync(join(root, path)) && !tracked) {
			absent++;
			continue;
		}
		// `-r`: an entry may name a directory. `--ignore-unmatch`: present in the
		// worktree but not the index is what a conflicted merge leaves. `--`: an
		// entry is never an option.
		const done = gitTry(
			['rm', '-q', '-f', '-r', '--ignore-unmatch', '--', path],
			root,
		);
		if (done.status !== 0) {
			out.fail(`git rm ${path} failed\n${done.stderr.trim()}`);
			return 1;
		}
		// An untracked directory (a merge can leave one) survives `git rm`.
		rmSync(join(root, path), {recursive: true, force: true});
		out.note(`dropped ${path}`);
		removed++;
	}
	if (removed === 0) {
		out.pass(
			`Nothing to drop: all ${absent} omitted path(s) are already absent.`,
		);
	} else {
		out.pass(`Dropped ${removed} path(s); ${absent} were already absent.`);
	}

	if (!mergeHead(root)) {
		out.note(
			'Not in a merge, so the list was not checked against the stem. The checks\n' +
				"  that catch a path nobody listed, a file left at the stem's old version\n" +
				'  and a modified file with no reason:\n' +
				'    pnpm exec offshoot tree check',
		);
		return 0;
	}
	return options.runChecks().then((code) => {
		if (code === 1) {
			out.fail(
				'Resolve that before committing the merge: list the path with its reason, ' +
					"take the stem's version, or fix the import.",
			);
			return 1;
		}
		out.pass('Now commit the merge.');
		return 0;
	});
}
