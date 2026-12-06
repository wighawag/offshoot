/**
 * Which stems a node is compared against, resolved the same way for every
 * check:
 *
 *   1. refs on the command line, several for a node with several stems;
 *   2. else `OFFSHOOT_STEM_REFS` (space separated), which points a node's
 *      suite at stems that are not yet where the config says (a preview
 *      branch merged from preview branches);
 *   3. else the node's stems in `fanout.config.json` on the `offshoot` branch
 *      (local, unless `origin/offshoot` is a newer version of it), as
 *      offshoot-fanout reads it: an in-repo stem is that branch here (local or
 *      `origin`, the newer), a cross-repo one `stem/<stemBranch>`.
 *
 * Each stem comes with its tip and its BASE, the merge base with HEAD (the
 * stem commit last merged). A merge in progress is the caller's: `MERGE_HEAD`
 * stands in for the stem it is a newer version of.
 */

import {FETCH_REMEDY, commitOf, git, isAncestor} from './common.js';

export interface Stem {
	/** How it was named: the ref given, or the ref it resolved to. */
	how: string;
	tip: string;
	base: string;
}

export type StemSource = 'argv' | 'env' | 'config';

export type Stems =
	| {
			kind: 'stems';
			source: StemSource;
			stems: Stem[];
			/** Stems named but not here (or sharing no history with HEAD). */
			missing: string[];
			/** The list names a node the config does not list (see divergences). */
			unknownNode?: string;
	  }
	| {kind: 'root'; reason: string}
	| {kind: 'error'; reason: string; fatal?: boolean};

interface Named {
	name: string;
	candidates: string[];
}

interface FanoutBranch {
	stem?: string | string[];
	stemBranch?: string;
}
interface FanoutConfig {
	stem?: string | null;
	branches?: Record<string, FanoutBranch>;
}

/** `fanout.config.json` from the `offshoot` branch, local or origin's. */
export function readFanoutConfig(root: string): FanoutConfig | undefined {
	const local = commitOf(root, 'refs/heads/offshoot');
	const remote = commitOf(root, 'refs/remotes/origin/offshoot');
	// A local config branch nobody fast-forwarded would otherwise hide every
	// branch added to the config since.
	const ref =
		local && remote && local !== remote && isAncestor(root, local, remote)
			? remote
			: (local ?? remote);
	const text = ref ? git(root, ['show', `${ref}:fanout.config.json`]) : '';
	if (!text) return undefined;
	return JSON.parse(text) as FanoutConfig;
}

export const NO_CONFIG =
	'no ref given, no merge in progress, and no `offshoot` branch (local or ' +
	'origin) holding fanout.config.json, so there is nothing to compare ' +
	`against: ${FETCH_REMEDY}`;

function fromConfig(
	root: string,
	node: string,
	listName: string,
):
	| {named: Named[]; unknownNode?: string}
	| {kind: 'root'; reason: string}
	| {kind: 'error'; reason: string; fatal?: boolean} {
	let config: FanoutConfig | undefined;
	try {
		config = readFanoutConfig(root);
	} catch (err) {
		return {
			kind: 'error',
			reason: `fanout.config.json on the offshoot branch is not JSON: ${String(err)}`,
			fatal: true,
		};
	}
	if (!config) return {kind: 'error', reason: NO_CONFIG};
	const branches = config.branches ?? {main: {}};
	const listed = Object.keys(branches).join(', ');
	const unknown =
		`${listName} names the node \`${node}\` (its last \`[branch]\` marker, ` +
		`or \`main\` without one), and fanout.config.json lists no such branch ` +
		`(it lists ${listed}). A list that came from another repo by cascade is ` +
		`not this one's: write this node's own.`;
	let entry = branches[node];
	let unknownNode: string | undefined;
	if (!entry) {
		// A list that came from another repo by cascade names one of THAT repo's
		// branches: it is checked with this repo's `main` stems, and only wrong
		// if it is not the stem's own list byte for byte.
		unknownNode = unknown;
		entry = branches.main;
	}
	if (!entry) return {kind: 'error', reason: unknown, fatal: true};
	if (entry.stem) {
		const stems = Array.isArray(entry.stem) ? entry.stem : [entry.stem];
		return {
			unknownNode,
			named: stems.map((branch) => ({
				name: branch,
				candidates: [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`],
			})),
		};
	}
	if (config.stem === null || config.stem === undefined) {
		return {
			kind: 'root',
			reason:
				`the node \`${node}\` is a root of the tree ("stem": null), ` +
				`so there is nothing above it to compare against`,
		};
	}
	const branch = entry.stemBranch ?? 'main';
	return {
		unknownNode,
		named: [
			{name: `stem/${branch}`, candidates: [`refs/remotes/stem/${branch}`]},
		],
	};
}

/** The stem commit last merged, from the newer of a stem's candidate refs. */
function locate(root: string, named: Named): Stem | undefined {
	let best: Stem | undefined;
	for (const ref of named.candidates) {
		const tip = commitOf(root, ref);
		if (!tip) continue;
		const base = git(root, ['merge-base', 'HEAD', tip]);
		if (!base) continue;
		if (!best || isAncestor(root, best.base, base)) {
			best = {
				how: ref.replace(/^refs\/(heads|remotes)\//, ''),
				tip,
				base,
			};
		}
	}
	return best;
}

export function resolveStems(options: {
	root: string;
	refs: string[];
	env: Record<string, string | undefined>;
	node: string;
	listName: string;
}): Stems {
	const {root, refs, node, listName} = options;
	const fromEnv = (options.env.OFFSHOOT_STEM_REFS ?? '')
		.split(/\s+/)
		.filter((ref) => ref.length > 0);

	let source: StemSource;
	let named: Named[];
	let unknownNode: string | undefined;
	if (refs.length > 0 || fromEnv.length > 0) {
		source = refs.length > 0 ? 'argv' : 'env';
		named = [];
		for (const ref of refs.length > 0 ? refs : fromEnv) {
			const commit = commitOf(root, ref);
			if (!commit) {
				return {
					kind: 'error',
					reason: `cannot resolve the ref you gave: ${ref}`,
					fatal: true,
				};
			}
			named.push({name: ref, candidates: [commit]});
		}
	} else {
		source = 'config';
		const resolved = fromConfig(root, node, listName);
		if ('kind' in resolved) return resolved;
		named = resolved.named;
		unknownNode = resolved.unknownNode;
	}

	const stems: Stem[] = [];
	const missing: string[] = [];
	for (const one of named) {
		const found = locate(root, one);
		if (!found) {
			missing.push(one.name);
			continue;
		}
		stems.push(source === 'config' ? found : {...found, how: one.name});
	}
	return {kind: 'stems', source, stems, missing, unknownNode};
}

export function missingMessage(missing: string[]): string {
	return (
		`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not here ` +
		`(or share${missing.length === 1 ? 's' : ''} no history with HEAD): ` +
		FETCH_REMEDY
	);
}

/** A stem as omissions and drift compare against it: its tip, and the base. */
export interface TipStem {
	tip: string;
	/** What this node last took from it: MERGE_HEAD itself during a merge. */
	base: string;
	how: string;
}

export type TipStems =
	| {kind: 'stems'; stems: TipStem[]; notes: string[]}
	| {kind: 'root'; reason: string}
	| {kind: 'error'; reason: string};

/**
 * The stems omissions and drift compare against. Refs on the command line are
 * used as given, and alone (as the scripts these checks replace did). Otherwise
 * a merge in progress compares against MERGE_HEAD, which IS the stem commit
 * being merged, plus any other stem it is not a newer version of; and outside
 * a merge, `OFFSHOOT_STEM_REFS` or the config.
 */
export function tipStems(options: {
	root: string;
	refs: string[];
	env: Record<string, string | undefined>;
	node: string;
	listName: string;
	merging: string | undefined;
}): TipStems {
	const {merging} = options;
	const resolved = resolveStems(options);
	const notes: string[] = [];
	if (options.refs.length > 0 || !merging) {
		if (resolved.kind !== 'stems') return resolved;
		if (resolved.missing.length > 0) {
			return {kind: 'error', reason: missingMessage(resolved.missing)};
		}
		if (resolved.stems.length === 0) {
			return {kind: 'error', reason: 'nothing to compare against'};
		}
		return {
			kind: 'stems',
			notes,
			stems: resolved.stems.map((stem) => ({
				tip: stem.tip,
				base: stem.base,
				how:
					resolved.source === 'argv'
						? `the ref you gave (${stem.how})`
						: stem.how,
			})),
		};
	}
	const stems: TipStem[] = [
		{tip: merging, base: merging, how: 'MERGE_HEAD (a merge in progress)'},
	];
	if (resolved.kind !== 'stems') {
		notes.push(`compared against MERGE_HEAD only, since ${resolved.reason}`);
	} else {
		for (const stem of resolved.stems) {
			if (!isAncestor(options.root, stem.base, merging)) stems.push(stem);
		}
		if (resolved.missing.length > 0) {
			notes.push(
				`compared against MERGE_HEAD only for ${resolved.missing.join(', ')}, ` +
					`which ${resolved.missing.length === 1 ? 'is' : 'are'} not here`,
			);
		}
	}
	return {kind: 'stems', stems, notes};
}
