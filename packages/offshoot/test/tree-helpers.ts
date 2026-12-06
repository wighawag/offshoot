/**
 * Scratch template trees for the `offshoot tree` verbs: real git repositories
 * in temp directories, as the scripts these verbs replace were tested in the
 * nodes (template-svelte `web/test/check-*.test.ts`).
 */

import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import type {Logger} from '../src/types.js';
import {
	treeApplyOmissions,
	treeCheck,
	treeFetchStems,
	type TreeCheckName,
} from '../src/tree/index.js';

const made: string[] = [];

export function cleanupTreeDirs(): void {
	while (made.length > 0) {
		const dir = made.pop();
		if (dir) rmSync(dir, {recursive: true, force: true});
	}
}

export function tempBase(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	made.push(dir);
	return dir;
}

const IDENTITY = ['-c', 'user.email=test@example.com', '-c', 'user.name=test'];

export function git(cwd: string, args: string[]): string {
	const done = spawnSync('git', [...IDENTITY, ...args], {
		cwd,
		encoding: 'utf8',
	});
	if (done.status !== 0) {
		throw new Error(`git ${args.join(' ')} failed: ${done.stderr}`);
	}
	return done.stdout.trim();
}

/** git, without throwing: for a merge expected to conflict. */
export function gitTry(cwd: string, args: string[]): number | null {
	return spawnSync('git', [...IDENTITY, ...args], {cwd, encoding: 'utf8'})
		.status;
}

export function write(dir: string, files: Record<string, string>): void {
	for (const [file, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, file)), {recursive: true});
		writeFileSync(join(dir, file), content);
	}
}

export function commit(
	dir: string,
	files: Record<string, string>,
	message: string,
): void {
	write(dir, files);
	git(dir, ['add', '-A']);
	git(dir, ['commit', '-qm', message]);
}

/** The `tree` section every scratch node carries, as a tree's nodes would. */
export function treeConfig(
	checks: TreeCheckName[] = ['omissions', 'divergences', 'drift'],
	extra: Record<string, unknown> = {},
): string {
	return `${JSON.stringify({tree: {checks, ...extra}}, null, 2)}\n`;
}

/**
 * A repo with a `stem` branch holding `files` (and the tree config and an
 * empty omissions list), and a `child` branch forked from it, checked out.
 */
export function scratch(
	files: Record<string, string>,
	checks?: TreeCheckName[],
): string {
	const dir = tempBase('offshoot-tree-');
	git(dir, ['init', '-q', '-b', 'stem', '.']);
	commit(
		dir,
		{
			'offshoot.config.json': treeConfig(checks),
			'.offshoot-omissions': '# nothing\n',
			...files,
		},
		'stem: init',
	);
	git(dir, ['checkout', '-q', '-b', 'child']);
	return dir;
}

/** The `offshoot` config branch, made with plumbing as offshoot-fanout does. */
export function fanoutConfig(
	dir: string,
	value: unknown,
	ref = 'refs/heads/offshoot',
	parent?: string,
): string {
	const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], {
		cwd: dir,
		input: JSON.stringify(value, null, 2),
		encoding: 'utf8',
	}).stdout.trim();
	const tree = spawnSync('git', ['mktree'], {
		cwd: dir,
		input: `100644 blob ${blob}\tfanout.config.json\n`,
		encoding: 'utf8',
	}).stdout.trim();
	const made = git(dir, [
		'commit-tree',
		tree,
		...(parent ? ['-p', parent] : []),
		'-m',
		'config',
	]);
	git(dir, ['update-ref', ref, made]);
	return made;
}

export interface Run {
	status: number;
	output: string;
}

function capture(): {log: Logger; lines: string[]} {
	const lines: string[] = [];
	return {
		lines,
		log: {
			info: (msg) => lines.push(msg),
			warn: (msg) => lines.push(msg),
			debug: () => {},
		},
	};
}

export async function check(
	dir: string,
	name?: TreeCheckName,
	refs: string[] = [],
	stemRefs = '',
): Promise<Run> {
	const {log, lines} = capture();
	const result = await treeCheck({
		cwd: dir,
		check: name,
		refs,
		env: {OFFSHOOT_STEM_REFS: stemRefs},
		log,
	});
	return {status: result.code, output: lines.join('\n')};
}

export async function fetchStems(dir: string): Promise<Run> {
	const {log, lines} = capture();
	const result = await treeFetchStems({cwd: dir, log});
	return {status: result.code, output: lines.join('\n')};
}

export async function applyOmissions(dir: string): Promise<Run> {
	const {log, lines} = capture();
	const result = await treeApplyOmissions({
		cwd: dir,
		env: {OFFSHOOT_STEM_REFS: ''},
		log,
	});
	return {status: result.code, output: lines.join('\n')};
}
