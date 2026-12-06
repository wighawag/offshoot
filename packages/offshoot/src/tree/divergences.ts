/**
 * `offshoot tree check divergences`: is every shared file this node MODIFIES
 * listed in `.offshoot-divergences`, with its reason, and does every listed
 * file still differ?
 *
 * A node carries its stem's files byte for byte, not at all (the omissions
 * list), or modified. This records the third, so a cascade reviewer meeting a
 * conflict can tell a decision from drift.
 *
 * A file is MODIFIED when the stem commit last merged has it and the WORKING
 * TREE differs (an edit fails before it is committed; renames count as a
 * deletion and an addition; paths still in conflict are skipped). With several
 * stems, a file is modified only when it differs from EVERY stem that has it:
 * a file one stem brought is that stem's.
 *
 * The list: `<path>  <reason>` per line, `#` comments, `[<branch>]` starting a
 * section. An in-repo branch inherits its stem branch's list by merge and adds
 * its own entries below its marker: only the LAST section is this node's and
 * checked; the ones above are its stems', checked there. A node that has not
 * written a list carries its stem's byte for byte: nothing is checked (2).
 */

import type {TreeCode} from './common.js';
import {
	type ResolvedTree,
	divergenceSections,
	git,
	gitOrThrow,
	isAncestor,
	mergeHead,
	nulSplit,
	readText,
	report,
	short,
} from './common.js';
import {missingMessage, resolveStems} from './stems.js';
import type {Logger} from '../types.js';

export function checkDivergences(options: {
	root: string;
	tree: ResolvedTree;
	refs: string[];
	env: Record<string, string | undefined>;
	log: Logger;
}): TreeCode {
	const {root, tree, refs, env} = options;
	const out = report(options.log);
	const LIST = tree.divergencesList;

	const listText = readText(root, LIST);
	if (listText === undefined) {
		out.skip(`divergences: no ${LIST} here, so there is nothing to check`);
		return 2;
	}
	const sections = divergenceSections(listText);
	const own = sections.at(-1)!;
	const node = own.branch ?? 'main';
	const inherited = sections.slice(0, -1).flatMap((section) => section.entries);

	const head = git(root, ['rev-parse', 'HEAD'])!;
	const merging = mergeHead(root);

	const resolved = resolveStems({root, refs, env, node, listName: LIST});
	if (resolved.kind === 'root') {
		const entries = [...inherited, ...own.entries];
		if (entries.length > 0) {
			out.fail(
				`divergences: ${resolved.reason}, and ${LIST} holds ` +
					`${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}: there is ` +
					`nothing above the root to differ FROM`,
			);
			return 1;
		}
		out.skip(`divergences: ${resolved.reason}`);
		return 2;
	}
	let configError: string | undefined;
	let bases: {commit: string; how: string}[] = [];
	let unknownNode: string | undefined;
	if (resolved.kind === 'error') {
		if (resolved.fatal || !merging) {
			out.fail(`divergences: ${resolved.reason}`);
			return 1;
		}
		configError = resolved.reason;
	} else {
		unknownNode = resolved.unknownNode;
		if (resolved.missing.length > 0) {
			const message = missingMessage(resolved.missing);
			if (!merging) {
				out.fail(`divergences: ${message}`);
				return 1;
			}
			configError = message;
		}
		bases = resolved.stems.map((stem) => ({commit: stem.base, how: stem.how}));
	}

	let compared = bases;
	if (merging) {
		// MERGE_HEAD is the newer version of the stem being merged: it replaces
		// that stem's last-merged commit. The others stay.
		compared = [
			{commit: merging, how: 'MERGE_HEAD (a merge in progress)'},
			...bases.filter((base) => !isAncestor(root, base.commit, merging)),
		];
		if (configError) {
			out.note(`note: compared against MERGE_HEAD only, since ${configError}`);
		}
	} else if (compared.length === 0) {
		out.fail(`divergences: ${configError ?? 'nothing to compare against'}`);
		return 1;
	}

	for (const base of compared) {
		if (!merging && base.commit === head) {
			out.fail(
				`divergences: ${base.how} IS this commit (${short(head)}), so there is ` +
					`nothing to compare against. That is not a pass: check the ref.`,
			);
			return 1;
		}
	}

	// A node that has not written a list carries its stem's by cascade.
	for (const base of compared) {
		const theirs = git(root, ['show', `${base.commit}:${LIST}`]);
		if (theirs !== undefined && theirs === listText.trim()) {
			out.skip(
				`divergences: ${LIST} is ${base.how.split(' ')[0]}'s byte for byte, so ` +
					`this node has no list of its own yet and nothing here is checked`,
			);
			return 2;
		}
	}
	if (unknownNode) {
		out.fail(`divergences: ${unknownNode}`);
		return 1;
	}

	const unmerged = new Set(
		nulSplit(gitOrThrow(root, ['ls-files', '-u', '-z'])).map((line) =>
			line.slice(line.indexOf('\t') + 1),
		),
	);

	const against = (commit: string) => {
		const status = nulSplit(
			gitOrThrow(root, ['diff', '--name-status', '--no-renames', '-z', commit]),
		);
		const modified = new Set<string>();
		const added = new Set<string>();
		for (let i = 0; i + 1 < status.length; i += 2) {
			const kind = status[i]![0];
			const path = status[i + 1]!;
			if (unmerged.has(path) || path === LIST) continue;
			if (kind === 'M' || kind === 'T') modified.add(path);
			else if (kind === 'A') added.add(path);
		}
		return {modified, added};
	};

	const diffs = compared.map((base) => against(base.commit));
	const candidates = new Set(diffs.flatMap((diff) => [...diff.modified]));
	const divergent = [...candidates]
		.filter((path) =>
			diffs.every((diff) => diff.modified.has(path) || diff.added.has(path)),
		)
		.sort();

	const problems: [string, string[]][] = [];

	const bare = [...inherited, ...own.entries].filter(
		(entry) => entry.reason.length === 0,
	);
	if (bare.length > 0) {
		problems.push([
			'these entries have no reason, and an unexplained entry is how a ' +
				'divergence outlives the reason for it:',
			bare.map((entry) => `line ${entry.line}: ${entry.path}`),
		]);
	}

	const seen = new Set<string>();
	const twice = own.entries.filter(
		(entry) => seen.has(entry.path) || !seen.add(entry.path),
	);
	if (twice.length > 0) {
		problems.push(['listed twice:', twice.map((entry) => entry.path)]);
	}

	const listed = new Set(own.entries.map((entry) => entry.path));
	const unlisted = divergent.filter((path) => !listed.has(path));
	if (unlisted.length > 0) {
		problems.push([
			`these differ from the stem's and are not in ${LIST}` +
				`${own.branch ? ` (its [${own.branch}] section)` : ''}: list each with ` +
				`the reason it must differ, or take the stem's ` +
				`(git checkout <stem commit> -- <path>):`,
			unlisted,
		]);
	}

	const differing = new Set(divergent);
	const stale = [...listed].filter((path) => !differing.has(path)).sort();
	if (stale.length > 0) {
		problems.push([
			`these are listed in ${LIST} but do not differ from the stem's, or are ` +
				`not one of its files: remove them from the list:`,
			stale,
		]);
	}

	const where = compared
		.map((base) => `${short(base.commit)} (${base.how})`)
		.join(', ');

	if (problems.length === 0) {
		out.pass(
			`divergences: ${divergent.length} shared file(s) differ from ${where}, ` +
				`each listed with its reason, for the node ${node}` +
				(inherited.length > 0
					? ` (${inherited.length} inherited entries, its stems', checked there)`
					: ''),
		);
		return 0;
	}

	out.fail(`divergences: ${LIST} does not describe the node ${node}:`);
	for (const [what, paths] of problems) {
		out.detail(`  ${what}`);
		for (const path of paths) out.detail(`    ${path}`);
	}
	out.detail(`  Compared against ${where}.`);
	return 1;
}
