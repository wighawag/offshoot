/**
 * `offshoot tree check imports`: every import in the configured roots names a
 * file that exists.
 *
 * A cascade breaks a node most quietly through a hunk that merges CLEANLY: a
 * file the stem deleted that the node still imports, or files arriving with
 * imports of something the node deleted long ago (measured twice in
 * wighawag's tree, 2026-09-09 and 2026-09-23). Neither is a conflict, and
 * neither shows in `git status`. This walks the tree with no install beyond
 * the package's own TypeScript, no sync and no compile, so it runs in the
 * middle of a merge.
 *
 * Imports are read with the compiler's own scanner (`ts.preProcessFile`), not
 * a regex: tests carry import statements as DATA, which a regex reports. The
 * TypeScript is the checked package's (offshoot does not depend on it), and
 * its absence fails the check rather than degrading it. Relative and `#`
 * specifiers are resolved (`#` through the package's `imports`; an undeclared
 * one is dangling); bare specifiers are packages, `pnpm install`'s question;
 * `$app/*` and `./$types` are SvelteKit's, with no file behind them. A missing
 * target that git ignores (as written, or in any spelling it may have on disk
 * when the specifier names no file kind) is a build step's output, absent
 * until that step runs, not a dangling import.
 */

import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {
	dirname,
	extname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from 'node:path';
import type {Logger} from '../types.js';
import {type ResolvedTree, type TreeCode, report} from './common.js';

interface Scanner {
	preProcessFile(
		text: string,
		readImportFiles: boolean,
		detectJavaScriptImports: boolean,
	): {importedFiles: readonly {fileName: string}[]};
}

const SOURCE = new Set(['.ts', '.js', '.mjs', '.svelte']);

/** The path segment of a `#` specifier the package does not declare. */
const UNDECLARED = '<undeclared subpath import>';

/** Extensions that make a specifier name one file: only it is asked of git. */
const NAMED = new Set([...SOURCE, '.json']);

const SKIP_DIRS = [
	'node_modules',
	'.git',
	'.svelte-kit',
	'build',
	'dist',
	'generated',
	'test-results',
	'playwright-report',
];

/** What a specifier may be spelled as on disk (presence, not precedence). */
const CANDIDATES = [
	'',
	'.ts',
	'.js',
	'.svelte',
	'.svelte.ts',
	'.json',
	'.mjs',
	'/index.ts',
	'/index.js',
	'/index.svelte',
];

function walk(dir: string, skip: Set<string>, found: string[]): string[] {
	let entries;
	try {
		entries = readdirSync(dir, {withFileTypes: true});
	} catch {
		// A root this node does not have is not a failure (no `e2e`, say).
		return found;
	}
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (!skip.has(entry.name)) walk(path, skip, found);
			continue;
		}
		const dot = entry.name.lastIndexOf('.');
		if (dot >= 0 && SOURCE.has(entry.name.slice(dot))) found.push(path);
	}
	return found;
}

/** A `.svelte` file's `<script>` blocks; anything else whole. */
function scriptsIn(file: string, text: string): string[] {
	if (!file.endsWith('.svelte')) return [text];
	const blocks: string[] = [];
	const tag = /<script\b[^>]*>([\s\S]*?)<\/script>/g;
	let match;
	while ((match = tag.exec(text)) !== null) blocks.push(match[1]!);
	return blocks;
}

function subpathImports(pkgDir: string): {key: string; target: string}[] {
	let imports: Record<string, unknown> = {};
	try {
		const pkg = JSON.parse(
			readFileSync(join(pkgDir, 'package.json'), 'utf8'),
		) as {imports?: Record<string, unknown>};
		imports = pkg.imports ?? {};
	} catch {
		// Nothing declared: every `#` specifier is reported.
	}
	// Only string targets; a conditional target object is skipped, not guessed.
	return Object.entries(imports).flatMap(([key, target]) =>
		typeof target === 'string' ? [{key, target}] : [],
	);
}

function targetOf(
	specifier: string,
	file: string,
	pkgDir: string,
	imports: {key: string; target: string}[],
): string | undefined {
	// A bundler's query (Vite's `?raw`, `?url`, `?enhanced`) is no part of
	// the path.
	const query = specifier.indexOf('?');
	if (query >= 0) specifier = specifier.slice(0, query);
	if (specifier.endsWith('$types')) return undefined;
	if (specifier.startsWith('#')) {
		for (const {key, target} of imports) {
			if (key === specifier) return resolve(pkgDir, target);
			if (key.endsWith('/*') && specifier.startsWith(key.slice(0, -1))) {
				const rest = specifier.slice(key.length - 1);
				return resolve(pkgDir, target.replace('*', rest));
			}
		}
		return join(pkgDir, UNDECLARED, specifier);
	}
	if (specifier.startsWith('$')) return undefined;
	if (specifier.startsWith('.')) return resolve(dirname(file), specifier);
	return undefined;
}

function exists(target: string): boolean {
	for (const suffix of CANDIDATES) {
		const candidate = target + suffix;
		if (!existsSync(candidate)) continue;
		// A directory alone is not a module: a deleted barrel leaves exactly that.
		if (suffix === '' && statSync(candidate).isDirectory()) continue;
		return true;
	}
	// `./foo.js` meaning `./foo.ts` is ordinary in a TypeScript source tree.
	if (target.endsWith('.js') && existsSync(`${target.slice(0, -3)}.ts`)) {
		return true;
	}
	return false;
}

/**
 * The paths among `paths` (absolute) that git ignores, asked once with
 * `git check-ignore --stdin`. Outside a git repository nothing is ignored.
 */
function ignoredByGit(root: string, paths: string[]): Set<string> {
	// git refuses a path outside the repository, and stops there.
	const inside = paths
		.map((p) => relative(root, p))
		.filter(
			(p) =>
				p !== '' && p !== '..' && !p.startsWith(`..${sep}`) && !isAbsolute(p),
		);
	if (inside.length === 0) return new Set();
	let stdout = '';
	try {
		stdout = execFileSync('git', ['check-ignore', '--stdin', '-z'], {
			cwd: root,
			input: inside.join('\0'),
			encoding: 'utf8',
			stdio: ['pipe', 'pipe', 'pipe'],
			maxBuffer: 64 * 1024 * 1024,
		});
	} catch (err) {
		// Exit 1 is "none of them is ignored"; anything else (not a git
		// repository) leaves every missing target reported.
		const e = err as {status?: number; stdout?: string};
		stdout = e.status === 1 ? '' : (e.stdout?.toString() ?? '');
	}
	return new Set(
		stdout
			.split('\0')
			.filter(Boolean)
			.map((p) => resolve(root, p)),
	);
}

export interface DanglingImport {
	file: string;
	specifier: string;
}

/** Every import under the roots naming a path the repo does not have. */
export function findDanglingImports(options: {
	root: string;
	tree: ResolvedTree;
	ts: Scanner;
}): {dangling: DanglingImport[]; files: number} {
	const {root, tree, ts} = options;
	const pkgDir = join(root, tree.imports.package);
	const skip = new Set([...SKIP_DIRS, ...tree.imports.skipDirs]);
	const imports = subpathImports(pkgDir);
	const missing: (DanglingImport & {target: string})[] = [];
	let files = 0;
	for (const rootDir of tree.imports.roots) {
		for (const file of walk(join(pkgDir, rootDir), skip, []).sort()) {
			files++;
			const text = readFileSync(file, 'utf8');
			for (const script of scriptsIn(file, text)) {
				const found = ts.preProcessFile(script, true, true);
				for (const {fileName: specifier} of found.importedFiles) {
					const target = targetOf(specifier, file, pkgDir, imports);
					if (target === undefined || exists(target)) continue;
					missing.push({file: relative(root, file), specifier, target});
				}
			}
		}
	}
	// A target naming a file kind is asked as written, and `./foo.js` also as
	// the `foo.ts` it may mean (both must be ignored); one without (`./foo`,
	// `./made.gen`) in every spelling it may have on disk (one is enough). An
	// undeclared `#` specifier is never build output.
	const asked = (target: string): {all: boolean; paths: string[]} =>
		target.includes(UNDECLARED)
			? {all: false, paths: []}
			: extname(target) === '.js'
				? {all: true, paths: [target, `${target.slice(0, -3)}.ts`]}
				: NAMED.has(extname(target))
					? {all: true, paths: [target]}
					: {all: false, paths: CANDIDATES.map((c) => target + c)};
	const ignored = ignoredByGit(root, [
		...new Set(missing.flatMap(({target}) => asked(target).paths)),
	]);
	const generated = (target: string): boolean => {
		const {all, paths} = asked(target);
		const hit = (p: string) => ignored.has(p);
		return paths.length > 0 && (all ? paths.every(hit) : paths.some(hit));
	};
	const dangling = missing
		.filter(({target}) => !generated(target))
		.map(({file, specifier}) => ({file, specifier}));
	return {dangling, files};
}

export function checkImports(options: {
	root: string;
	tree: ResolvedTree;
	log: Logger;
}): TreeCode {
	const {root, tree} = options;
	const out = report(options.log);
	const pkg = tree.imports.package;

	let ts: Scanner;
	try {
		ts = createRequire(join(root, pkg, 'package.json'))(
			'typescript',
		) as Scanner;
	} catch {
		out.fail(
			`imports: no typescript resolvable from ${pkg}/ (install the project's ` +
				`dependencies first). It reads imports with the compiler's scanner ` +
				`rather than a regex, deliberately, and does not guess without it.`,
		);
		return 1;
	}

	const {dangling, files} = findDanglingImports({root, tree, ts});
	const where = tree.imports.roots.map((r) => `${pkg}/${r}`).join(', ');
	if (files === 0) {
		// Guards the guard: a renamed root would make the check vacuous forever.
		out.fail(
			`imports: no file to read under ${where}, so the check would pass while ` +
				`checking nothing: fix the tree section's imports`,
		);
		return 1;
	}
	if (dangling.length === 0) {
		out.pass(
			`imports: every import in ${files} file(s) under ${where} names a path that exists`,
		);
		return 0;
	}
	out.fail(
		`imports: ${dangling.length} import${dangling.length === 1 ? '' : 's'} ` +
			`name a path this node does not have:`,
	);
	for (const {file, specifier} of dangling) {
		out.detail(`    ${file}\n        ${specifier}`);
	}
	out.detail(
		`  After a cascade this is one defect from two sides: the merge DELETED\n` +
			`  something this node still imports, or a file ARRIVED importing\n` +
			`  something this node deleted long ago (a directory it replaced, most\n` +
			`  often). Neither shows up as a conflict.`,
	);
	return 1;
}
