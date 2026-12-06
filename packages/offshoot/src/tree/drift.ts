/**
 * `offshoot tree check drift`: is any file this node shares with a stem left
 * at an OLD version of the stem's?
 *
 * A cascade conflicts on a file the node also touched and is resolved "ours".
 * When the node's side was simply the stem's previous version, that is a
 * defect with no symptom: the file is a good file, just weeks old, so the tree
 * builds and every test passes, and the node goes on missing whatever the stem
 * added since. Measured in stratagems on 2026-11-15: three files, one of them
 * the game menu missing a whole mode.
 *
 * Exact, not a heuristic: a file here that differs from the stem's tip is
 * drift when its content is a blob the stem's history held AT THAT PATH, other
 * than the version this node last took (a node merely BEHIND its stem holds the
 * last merge's version, which the next merge replaces cleanly). A file the node
 * edited is a blob the stem never had, so it passes: that is a divergence, a
 * decision. "Here" is the index; a path still in conflict is skipped. With
 * several stems, each is checked on its own.
 */

import type {Logger} from '../types.js';
import {
	type ResolvedTree,
	type TreeCode,
	git,
	gitOrThrow,
	lines,
	mergeHead,
	nodeName,
	report,
	short,
} from './common.js';
import {type TipStem, tipStems} from './stems.js';

/** path -> blob in a commit's tree. */
function treeBlobs(root: string, commit: string): Map<string, string> {
	const blobs = new Map<string, string>();
	for (const line of lines(
		gitOrThrow(root, ['ls-tree', '-r', '--full-tree', commit]),
	)) {
		const tab = line.indexOf('\t');
		const [, type, blob] = line.slice(0, tab).split(' ');
		if (type === 'blob') blobs.set(line.slice(tab + 1), blob!);
	}
	return blobs;
}

/** path -> blob from the index, skipping anything still in conflict. */
function indexBlobs(root: string): Map<string, string> {
	const blobs = new Map<string, string>();
	const conflicted = new Set<string>();
	for (const line of lines(
		gitOrThrow(root, ['ls-files', '-s', '--full-name']),
	)) {
		const tab = line.indexOf('\t');
		const [, blob, stage] = line.slice(0, tab).split(' ');
		const path = line.slice(tab + 1);
		if (stage === '0') blobs.set(path, blob!);
		else conflicted.add(path);
	}
	for (const path of conflicted) blobs.delete(path);
	return blobs;
}

interface Seen {
	commit: string;
	merge: boolean;
}

/**
 * For each path, the blobs the stem's history held there, each with the
 * newest stem commit that replaced it (when the stem moved on from it).
 */
function stemHistory(
	root: string,
	tip: string,
	paths: string[],
): Map<string, Map<string, Seen | undefined>> {
	const history = new Map(
		paths.map((path) => [path, new Map<string, Seen | undefined>()]),
	);
	// Chunked, so no argument list the OS refuses.
	for (let i = 0; i < paths.length; i += 200) {
		const chunk = paths.slice(i, i + 200);
		const log = gitOrThrow(root, [
			'log',
			'--raw',
			'--no-abbrev',
			'--no-renames',
			'-m',
			'--format=commit %H %P',
			tip,
			'--',
			...chunk,
		]);
		let commit = '';
		let merge = false;
		for (const line of lines(log)) {
			if (line.startsWith('commit ')) {
				const [hash, ...parents] = line.slice('commit '.length).split(' ');
				commit = hash!;
				merge = parents.length > 1;
				continue;
			}
			if (!line.startsWith(':')) continue;
			const tab = line.indexOf('\t');
			const [, , before, after] = line.slice(1, tab).split(' ');
			const seen = history.get(line.slice(tab + 1));
			if (!seen) continue;
			// Newest first: the first commit seen replacing a blob is the last
			// time the stem had it; a commit of the stem's own beats a merge.
			if (!/^0+$/.test(before!)) {
				const known = seen.get(before!);
				if (!known || (known.merge && !merge))
					seen.set(before!, {commit, merge});
			}
			if (!/^0+$/.test(after!) && !seen.has(after!))
				seen.set(after!, undefined);
		}
	}
	return history;
}

interface Drifted {
	path: string;
	until?: string;
	stem: TipStem;
}

export function checkDrift(options: {
	root: string;
	tree: ResolvedTree;
	refs: string[];
	env: Record<string, string | undefined>;
	log: Logger;
}): TreeCode {
	const {root, tree} = options;
	const out = report(options.log);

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
		out.skip(`drift: ${resolved.reason}`);
		return 2;
	}
	if (resolved.kind === 'error') {
		out.fail(`drift: ${resolved.reason}`);
		return 1;
	}
	for (const note of resolved.notes) out.note(note);

	const head = git(root, ['rev-parse', 'HEAD']);
	const here = indexBlobs(root);
	const drifted: Drifted[] = [];
	const summary: string[] = [];

	for (const stem of resolved.stems) {
		if (stem.tip === head) {
			out.fail(
				`drift: ${short(stem.tip)} (${stem.how}) IS this commit, so there is ` +
					`nothing to compare against. That is not a pass: check the ref.`,
			);
			return 1;
		}
		const inStem = treeBlobs(root, stem.tip);
		if (inStem.size === 0) {
			out.fail(
				`drift: ${short(stem.tip)} has no tracked files at all, so every ` +
					`answer would be vacuous: check the ref.`,
			);
			return 1;
		}
		const atBase = stem.base === stem.tip ? inStem : treeBlobs(root, stem.base);
		const differing = [...here]
			.filter(([path, blob]) => inStem.has(path) && inStem.get(path) !== blob)
			.map(([path]) => path)
			.sort();
		const behind = new Set(
			differing.filter((path) => atBase.get(path) === here.get(path)),
		);
		const candidates = differing.filter((path) => !behind.has(path));
		const history = stemHistory(root, stem.tip, candidates);
		for (const path of candidates) {
			const blobs = history.get(path)!;
			const blob = here.get(path)!;
			if (blobs.has(blob)) {
				drifted.push({path, until: blobs.get(blob)?.commit, stem});
			}
		}
		summary.push(
			`${differing.length} shared file(s) differ from ${short(stem.tip)} ` +
				`(${stem.how})` +
				(behind.size > 0
					? `, ${behind.size} of them only behind it, as the last merge left them`
					: ''),
		);
	}

	if (drifted.length === 0) {
		out.pass(
			`drift: ${summary.join('; ')}; none is an old version of a stem's`,
		);
		return 0;
	}

	out.fail(
		`drift: ${drifted.length} shared file(s) are an OLD version of a stem's, ` +
			`not a version of this node's own:`,
	);
	for (const {path, until, stem} of drifted) {
		const when = until
			? `${stem.how}'s until ${short(until)} (${git(root, ['log', '-1', '--format=%s', until])})`
			: `a version ${stem.how}'s history holds`;
		out.detail(`    ${path}\n        ${when}`);
	}
	out.detail(
		`  Each was most likely left behind by a merge resolved "ours". Take the\n` +
			`  stem's version (git checkout <stem commit> -- <path>), or, if the file\n` +
			`  really is this node's now, make the edit that says so.`,
	);
	return 1;
}
