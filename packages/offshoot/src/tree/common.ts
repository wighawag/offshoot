/**
 * What the `offshoot tree` verbs share: git, the outcome type, the colours,
 * the `tree` section of the config, and the two list files.
 *
 * The verbs replace scripts that template trees built with offshoot-fanout
 * used to copy into every node (see `work/specs/tree-checks.md`). They read
 * only git and a few files, so they run in the middle of a conflicted merge.
 */

import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {findConfigFile, loadConfigFile} from '../config.js';
import {execFileSync} from 'node:child_process';
import type {Logger} from '../types.js';

export const TREE_CHECKS = [
	'omissions',
	'divergences',
	'drift',
	'imports',
] as const;
export type TreeCheckName = (typeof TREE_CHECKS)[number];

/** 0 done, 1 failed (or could not compare), 2 nothing done, and why. */
export type TreeCode = 0 | 1 | 2;

export interface TreeImportsConfig {
	/** The package whose imports are read, relative to the repo root. Default "web". */
	package?: string;
	/** Directories walked, relative to that package. Default ["src", "test", "e2e"]. */
	roots?: string[];
	/** Directory names never walked, added to the defaults. */
	skipDirs?: string[];
}

/** The `tree` section of `offshoot.config.*`. */
export interface TreeConfig {
	/** The checks `offshoot tree check` runs, in order. */
	checks?: TreeCheckName[];
	omissions?: {list?: string};
	divergences?: {list?: string};
	imports?: TreeImportsConfig;
}

export interface ResolvedTree {
	checks: TreeCheckName[];
	omissionsList: string;
	divergencesList: string;
	imports: Required<TreeImportsConfig>;
}

export const DEFAULT_OMISSIONS_LIST = '.offshoot-omissions';
export const DEFAULT_DIVERGENCES_LIST = '.offshoot-divergences';

/** The remedy for a stem that is not here, printed wherever one is missing. */
export const FETCH_REMEDY =
	'fetch them with\n  pnpm exec offshoot tree fetch-stems\n' +
	'  (every branch of origin, and the parent branch this node merges from), ' +
	'or pass the stem commits';

/** git in the repo; one large history or tree read can be big. */
function run(
	root: string,
	args: string[],
): {status: number; stdout: string; stderr: string} {
	try {
		const stdout = execFileSync('git', args, {
			cwd: root,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
			maxBuffer: 256 * 1024 * 1024,
		});
		return {status: 0, stdout, stderr: ''};
	} catch (err) {
		const e = err as {status?: number; stdout?: string; stderr?: string};
		return {
			status: typeof e.status === 'number' ? e.status : 1,
			stdout: e.stdout?.toString() ?? '',
			stderr: e.stderr?.toString() ?? String(err),
		};
	}
}

/** A git query whose failure means "no": a ref that is not there. */
export function git(root: string, args: string[]): string | undefined {
	const done = run(root, args);
	return done.status === 0 ? done.stdout.trim() : undefined;
}

/** A git read the check cannot do without: its failure fails the check. */
export function gitOrThrow(root: string, args: string[]): string {
	const done = run(root, args);
	if (done.status !== 0) {
		throw new Error(
			`git ${args.join(' ')} failed\n${(done.stderr || done.stdout).trim()}`,
		);
	}
	return done.stdout.trim();
}

export function commitOf(root: string, ref: string): string | undefined {
	return git(root, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]);
}

export function isAncestor(root: string, a: string, b: string): boolean {
	return run(root, ['merge-base', '--is-ancestor', a, b]).status === 0;
}

export function mergeHead(root: string): string | undefined {
	// `rev-parse`, never a test for `.git/MERGE_HEAD`: in a worktree `.git` is
	// a file, and that test is silently false.
	return commitOf(root, 'MERGE_HEAD');
}

export function lines(text: string | undefined): string[] {
	return (text ?? '').split('\n').filter((line) => line.length > 0);
}

export function nulSplit(text: string | undefined): string[] {
	return (text ?? '').split('\0').filter((part) => part.length > 0);
}

export function short(commit: string): string {
	return commit.slice(0, 8);
}

function colour(code: number) {
	return (text: string): string =>
		process.stdout.isTTY && !process.env.NO_COLOR
			? `\x1b[${code}m${text}\x1b[0m`
			: text;
}
export const red = colour(31);
export const green = colour(32);
export const yellow = colour(33);

/** Reporting, with the mark each outcome gets. */
export function report(log: Logger) {
	return {
		pass: (msg: string) => log.info(green(`✓ ${msg}`)),
		skip: (msg: string) => log.info(yellow(`- ${msg}`)),
		fail: (msg: string) => log.warn(red(`✗ ${msg}`)),
		note: (msg: string) => log.info(yellow(`  ${msg}`)),
		detail: (msg: string) => log.warn(msg),
	};
}

export type TreeLoad =
	| {kind: 'tree'; root: string; tree: ResolvedTree}
	| {kind: 'none'; root: string; reason: string}
	| {kind: 'error'; root?: string; reason: string};

/**
 * The repo's root and its `tree` section. No section is "nothing to do":
 * offshoot never copies its config into a generated project, so that is what
 * a project scaffolded from a node meets.
 */
export async function loadTree(cwd: string): Promise<TreeLoad> {
	const root = git(cwd, ['rev-parse', '--show-toplevel']);
	if (!root) return {kind: 'error', reason: 'not inside a git repository'};
	const file = findConfigFile(root);
	const none = {
		kind: 'none' as const,
		root,
		reason:
			'no `tree` section in offshoot.config here, so this is not a node of a ' +
			'template tree (a scaffolded project never is): nothing to do',
	};
	if (!file) return none;
	let config: {tree?: TreeConfig};
	try {
		config = (await loadConfigFile(file)) as {tree?: TreeConfig};
	} catch (err) {
		return {
			kind: 'error',
			root,
			reason: err instanceof Error ? err.message : String(err),
		};
	}
	const tree = config.tree;
	if (!tree || typeof tree !== 'object') return none;
	const checks = tree.checks ?? [...TREE_CHECKS];
	const unknown = checks.filter(
		(name) => !(TREE_CHECKS as readonly string[]).includes(name),
	);
	if (unknown.length > 0) {
		return {
			kind: 'error',
			root,
			reason:
				`the tree section lists checks offshoot does not know: ` +
				`${unknown.join(', ')} (it knows ${TREE_CHECKS.join(', ')})`,
		};
	}
	return {
		kind: 'tree',
		root,
		tree: {
			checks,
			omissionsList: tree.omissions?.list ?? DEFAULT_OMISSIONS_LIST,
			divergencesList: tree.divergences?.list ?? DEFAULT_DIVERGENCES_LIST,
			imports: {
				package: tree.imports?.package ?? 'web',
				roots: tree.imports?.roots ?? ['src', 'test', 'e2e'],
				skipDirs: tree.imports?.skipDirs ?? [],
			},
		},
	};
}

export function readText(root: string, path: string): string | undefined {
	const file = join(root, path);
	return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
}

/** An omissions list's entries: one literal path per line, `#` comments. */
export function omissionEntries(text: string): string[] {
	return text
		.split('\n')
		.map((line) => line.replace(/#.*$/, '').trim())
		.filter((line) => line.length > 0);
}

export interface DivergenceEntry {
	path: string;
	reason: string;
	line: number;
}
export interface DivergenceSection {
	branch: string | undefined;
	entries: DivergenceEntry[];
}

/** A divergences list's sections: `<path>  <reason>`, `[branch]` markers. */
export function divergenceSections(text: string): DivergenceSection[] {
	const sections: DivergenceSection[] = [{branch: undefined, entries: []}];
	text.split('\n').forEach((raw, index) => {
		const content = raw.replace(/#.*$/, '').trim();
		if (content.length === 0) return;
		const marker = /^\[([^\]]+)\]$/.exec(content);
		if (marker) {
			sections.push({branch: marker[1]!.trim(), entries: []});
			return;
		}
		const [path, ...rest] = content.split(/\s+/);
		sections.at(-1)!.entries.push({
			path: path!,
			reason: rest.join(' '),
			line: index + 1,
		});
	});
	return sections;
}

/**
 * The node checked here: the divergence list's last `[branch]` marker, else
 * `main`.
 */
export function nodeName(root: string, tree: ResolvedTree): string {
	const text = readText(root, tree.divergencesList);
	if (text === undefined) return 'main';
	return divergenceSections(text).at(-1)!.branch ?? 'main';
}
