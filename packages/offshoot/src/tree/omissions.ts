/**
 * `offshoot tree check omissions`: does `.offshoot-omissions` still describe
 * what this node omits from its stem?
 *
 * Two halves, each blind to what the other sees:
 *
 *  - OFFLINE: every listed path is still absent. A cascade meeting a file the
 *    node deleted stops on a modify/delete conflict, and one careless
 *    `git add -A` brings the file back.
 *  - AGAINST THE STEM: every path the node dropped is listed. "Deliberately
 *    absent" and "never existed here" look the same from inside one repo, so
 *    this needs the stem: a path present in the stem, absent here, and present
 *    at the merge base (the node had it once) is a deletion this node made. A
 *    path the stem added since the last merge is not one; it arrives with the
 *    next merge. A directory entry covers everything under it.
 *
 * "Here" is the index (`git ls-files`), not HEAD: during a merge HEAD is the
 * pre-merge commit while the index holds the resolution.
 */

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import type {Logger} from '../types.js';
import {
	type ResolvedTree,
	type TreeCode,
	git,
	gitOrThrow,
	lines,
	mergeHead,
	nodeName,
	omissionEntries,
	readText,
	report,
	short,
} from './common.js';
import {tipStems} from './stems.js';

export function checkOmissions(options: {
	root: string;
	tree: ResolvedTree;
	refs: string[];
	env: Record<string, string | undefined>;
	log: Logger;
}): TreeCode {
	const {root, tree} = options;
	const out = report(options.log);
	const LIST = tree.omissionsList;

	const text = readText(root, LIST);
	if (text === undefined) {
		out.fail(
			`omissions: no ${LIST} at the repo root, so nothing says what this ` +
				`node omits (an empty list is fine; a missing one checks nothing)`,
		);
		return 1;
	}
	const entries = omissionEntries(text);
	const normalised = entries.map((entry) => entry.replace(/\/+$/, ''));

	const back = entries.filter((entry) => existsSync(join(root, entry)));
	if (back.length > 0) {
		out.fail(
			`omissions: these paths are listed in ${LIST} but exist again, which ` +
				`is what a cascade does when a modify/delete conflict is resolved by ` +
				`keeping the file. Run \`pnpm exec offshoot tree apply-omissions\` to ` +
				`drop them, or remove them from the list if this node now wants them:`,
		);
		for (const path of back) out.detail(`    ${path}`);
		return 1;
	}

	const merging = mergeHead(root);
	const resolved = tipStems({
		root,
		refs: options.refs,
		env: options.env,
		node: nodeName(root, tree),
		listName: tree.divergencesList,
		merging,
	});
	if (resolved.kind === 'root') {
		if (entries.length > 0) {
			out.fail(
				`omissions: ${resolved.reason}, and ${LIST} lists ${entries.length} ` +
					`path(s): there is nothing above the root to omit FROM`,
			);
			return 1;
		}
		out.skip(`omissions: ${resolved.reason}`);
		return 2;
	}
	if (resolved.kind === 'error') {
		out.fail(`omissions: ${resolved.reason}`);
		return 1;
	}
	for (const note of resolved.notes) out.note(note);

	const head = git(root, ['rev-parse', 'HEAD']);
	const here = new Set(lines(gitOrThrow(root, ['ls-files'])));
	const covers = (path: string) =>
		normalised.some((entry) => path === entry || path.startsWith(`${entry}/`));

	const deleted = new Set<string>();
	for (const stem of resolved.stems) {
		if (stem.tip === head) {
			out.fail(
				`omissions: ${short(stem.tip)} (${stem.how}) IS this commit, so there ` +
					`is nothing to compare against. That is not a pass: check the ref.`,
			);
			return 1;
		}
		const inStem = lines(
			gitOrThrow(root, ['ls-tree', '-r', '--name-only', stem.tip]),
		);
		if (inStem.length === 0) {
			out.fail(
				`omissions: ${short(stem.tip)} has no tracked files at all, so every ` +
					`answer would be vacuous: check the ref.`,
			);
			return 1;
		}
		const base = git(root, ['merge-base', 'HEAD', stem.tip]);
		if (!base) {
			out.fail(
				`omissions: no merge base between HEAD and ${short(stem.tip)}, so ` +
					`these two histories are unrelated and nothing here can be an ` +
					`omission FROM it`,
			);
			return 1;
		}
		const atBase = new Set(
			lines(gitOrThrow(root, ['ls-tree', '-r', '--name-only', base])),
		);
		for (const path of inStem) {
			if (!here.has(path) && atBase.has(path)) deleted.add(path);
		}
	}

	const deletedHere = [...deleted].sort();
	const unlisted = deletedHere.filter((path) => !covers(path));
	const where = resolved.stems
		.map((stem) => `${short(stem.tip)} (${stem.how})`)
		.join(', ');

	if (unlisted.length === 0) {
		// The COUNT, so "covers all 0" is visible: zero is right for a sibling
		// branch, and wrong if you meant the repo's own stem.
		out.pass(
			`omissions: ${LIST} covers all ${deletedHere.length} path(s) this node ` +
				`drops from ${where}`,
		);
		return 0;
	}

	out.fail(
		`omissions: ${unlisted.length} path(s) are absent here, were inherited, ` +
			`and are not in ${LIST}:`,
	);
	for (const path of unlisted) out.detail(`    ${path}`);
	out.detail(
		`  Compared against ${where}.\n` +
			`  Each is a deletion nobody wrote down, so the next cascade that touches\n` +
			`  it stops with a modify/delete conflict and no way to look up whether it\n` +
			`  was deliberate. List it (a \`# reason\` after it), or restore it. A\n` +
			`  directory entry covers everything under it.`,
	);
	return 1;
}
