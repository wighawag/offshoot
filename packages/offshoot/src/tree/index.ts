/**
 * `offshoot tree`: the checks a node of a template tree runs on itself, and
 * the two commands around them. See `work/specs/tree-checks.md`.
 *
 * Every verb first reads the `tree` section of `offshoot.config.*`. Without
 * one (a project scaffolded from a node never has it) there is nothing to do,
 * which is exit code 2, never a pass.
 */

import {createLogger} from '../logger.js';
import type {Logger} from '../types.js';
import {applyOmissions} from './apply-omissions.js';
import {
	type ResolvedTree,
	TREE_CHECKS,
	type TreeCheckName,
	type TreeCode,
	FETCH_REMEDY,
	loadTree,
	report,
} from './common.js';
import {checkDivergences} from './divergences.js';
import {checkDrift} from './drift.js';
import {fetchStems} from './fetch-stems.js';
import {checkImports} from './imports.js';
import {checkOmissions} from './omissions.js';

export {TREE_CHECKS};
export type {TreeCheckName, TreeCode, TreeConfig} from './common.js';
export {findDanglingImports} from './imports.js';

interface Common {
	cwd: string;
	log?: Logger;
	/** Read for `OFFSHOOT_STEM_REFS`. Default: `process.env`. */
	env?: Record<string, string | undefined>;
}

export interface TreeCheckOptions extends Common {
	/** One check; none runs every check the config lists. */
	check?: TreeCheckName;
	/** Stem refs, as on the command line. */
	refs?: string[];
}

export interface TreeCheckResult {
	code: TreeCode;
	results: {check: TreeCheckName; code: TreeCode}[];
}

function runOne(
	name: TreeCheckName,
	options: {
		root: string;
		tree: ResolvedTree;
		refs: string[];
		env: Record<string, string | undefined>;
		log: Logger;
	},
): TreeCode {
	try {
		return dispatch(name, options);
	} catch (err) {
		report(options.log).fail(
			`${name}: ${err instanceof Error ? err.message : String(err)}`,
		);
		return 1;
	}
}

function dispatch(
	name: TreeCheckName,
	options: {
		root: string;
		tree: ResolvedTree;
		refs: string[];
		env: Record<string, string | undefined>;
		log: Logger;
	},
): TreeCode {
	switch (name) {
		case 'omissions':
			return checkOmissions(options);
		case 'divergences':
			return checkDivergences(options);
		case 'drift':
			return checkDrift(options);
		case 'imports':
			return checkImports(options);
	}
}

function worst(codes: TreeCode[]): TreeCode {
	if (codes.includes(1)) return 1;
	if (codes.includes(0)) return 0;
	return 2;
}

function runAll(
	tree: ResolvedTree,
	options: {
		root: string;
		refs: string[];
		env: Record<string, string | undefined>;
		log: Logger;
	},
): TreeCheckResult {
	const results = tree.checks.map((check) => ({
		check,
		code: runOne(check, {...options, tree}),
	}));
	return {code: worst(results.map((r) => r.code)), results};
}

export async function treeCheck(
	options: TreeCheckOptions,
): Promise<TreeCheckResult> {
	const log = options.log ?? createLogger();
	const out = report(log);
	const env = options.env ?? process.env;
	const refs = options.refs ?? [];
	if (
		options.check &&
		!(TREE_CHECKS as readonly string[]).includes(options.check)
	) {
		out.fail(
			`\`${options.check}\` is neither a check (offshoot knows ` +
				`${TREE_CHECKS.join(', ')}) nor a commit here; if it is a stem ref, ` +
				FETCH_REMEDY,
		);
		return {code: 1, results: []};
	}
	const loaded = await loadTree(options.cwd);
	if (loaded.kind === 'error') {
		out.fail(loaded.reason);
		return {code: 1, results: []};
	}
	if (loaded.kind === 'none') {
		out.skip(loaded.reason);
		return {code: 2, results: []};
	}
	const {root, tree} = loaded;
	if (options.check) {
		if (!tree.checks.includes(options.check)) {
			out.skip(
				`${options.check}: not in the tree section's checks ` +
					`(${tree.checks.join(', ') || 'none'}), so not run`,
			);
			return {code: 2, results: [{check: options.check, code: 2}]};
		}
		const code = runOne(options.check, {root, tree, refs, env, log});
		return {code, results: [{check: options.check, code}]};
	}
	return runAll(tree, {root, refs, env, log});
}

export async function treeFetchStems(
	options: Common,
): Promise<{code: TreeCode}> {
	const log = options.log ?? createLogger();
	const out = report(log);
	const loaded = await loadTree(options.cwd);
	if (loaded.kind === 'error') {
		out.fail(loaded.reason);
		return {code: 1};
	}
	if (loaded.kind === 'none') {
		out.skip(loaded.reason);
		return {code: 2};
	}
	return {code: fetchStems({root: loaded.root, tree: loaded.tree, log})};
}

export async function treeApplyOmissions(
	options: Common,
): Promise<{code: TreeCode}> {
	const log = options.log ?? createLogger();
	const out = report(log);
	const env = options.env ?? process.env;
	const loaded = await loadTree(options.cwd);
	if (loaded.kind === 'error') {
		out.fail(loaded.reason);
		return {code: 1};
	}
	if (loaded.kind === 'none') {
		out.skip(loaded.reason);
		return {code: 2};
	}
	const {root, tree} = loaded;
	const code = await applyOmissions({
		root,
		tree,
		log,
		runChecks: async () => {
			log.info('');
			return runAll(tree, {root, refs: [], env, log}).code;
		},
	});
	return {code};
}
