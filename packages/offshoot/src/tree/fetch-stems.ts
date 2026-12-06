/**
 * `offshoot tree fetch-stems`: fetch what the checks compare against into a
 * clone that does not have it yet.
 *
 * A CI checkout (and `actions/checkout` by default) is ONE commit of ONE
 * branch: no `offshoot` config branch, no stem branch, no history for a merge
 * base. The checks refuse there rather than pass, deliberately, so the answer
 * is to give them what they look at. A fresh clone lacks the parent too.
 *
 *   1. From `origin`, every branch into `refs/remotes/origin/*`, with the whole
 *      history (`--unshallow` in a shallow clone): the config branch, an
 *      in-repo stem, the history a merge base needs.
 *   2. When the node checked here (the divergence list's last `[branch]`
 *      marker, else `main`) is fed from another repo, the parent's branch
 *      (`stemBranch`, else `main`) into `refs/remotes/stem/<branch>`: from the
 *      `stem` remote when the clone has one, else the config's `stem`
 *      (`provider:owner/name`, `owner/name` for github, or a URL) over https,
 *      so a public parent needs no credentials.
 *
 * At the root, or with no config branch, there is no parent: step 1 only. A
 * failed fetch stops it with git's reason.
 */

import {gitTry} from '../git.js';
import type {Logger} from '../types.js';
import {
	type ResolvedTree,
	type TreeCode,
	git,
	nodeName,
	report,
} from './common.js';
import {readFanoutConfig} from './stems.js';

const HOSTED: Record<string, string> = {
	github: 'https://github.com/',
	gitlab: 'https://gitlab.com/',
	bitbucket: 'https://bitbucket.org/',
};

/** The parent named in the config, as a URL git can fetch. */
export function stemUrl(stem: string): string {
	const text = stem.trim();
	if (text.startsWith('-')) {
		throw new Error(
			`fanout.config.json names a stem git would read as an option: ${text}`,
		);
	}
	if (text.includes('://') || text.startsWith('git@')) return text;
	const colon = text.indexOf(':');
	if (colon > 0) {
		const base = HOSTED[text.slice(0, colon).toLowerCase()];
		if (!base) {
			throw new Error(`fanout.config.json names an unknown provider: ${text}`);
		}
		return `${base}${text.slice(colon + 1)}.git`;
	}
	return `${HOSTED.github}${text}.git`;
}

export function fetchStems(options: {
	root: string;
	tree: ResolvedTree;
	log: Logger;
}): TreeCode {
	const {root, tree} = options;
	const out = report(options.log);

	const fetch = (args: string[]): boolean => {
		const done = gitTry(['fetch', '--quiet', '--no-tags', ...args], root);
		if (done.status === 0) return true;
		out.fail(
			`git fetch ${args.join(' ')} failed\n${(done.stderr || done.stdout).trim()}`,
		);
		return false;
	};

	if (git(root, ['remote', 'get-url', 'origin']) === undefined) {
		out.fail(
			'this clone has no `origin` remote to fetch the config branch from',
		);
		return 1;
	}
	const shallow =
		git(root, ['rev-parse', '--is-shallow-repository']) === 'true';
	if (
		!fetch([
			...(shallow ? ['--unshallow'] : []),
			'origin',
			'+refs/heads/*:refs/remotes/origin/*',
		])
	) {
		return 1;
	}
	out.pass(`origin: every branch${shallow ? ', with its whole history' : ''}`);

	let config;
	try {
		config = readFanoutConfig(root);
	} catch (err) {
		out.fail(
			`fanout.config.json on the offshoot branch is not JSON: ${String(err)}`,
		);
		return 1;
	}
	if (!config) {
		out.skip(
			'no `offshoot` branch (local or origin) holds fanout.config.json, so there is no parent to fetch',
		);
		return 0;
	}
	if (config.stem === null || config.stem === undefined) {
		out.skip('the root of the tree ("stem": null): no parent');
		return 0;
	}

	const node = nodeName(root, tree);
	const branches = config.branches ?? {main: {}};
	const entry = branches[node] ?? branches.main;
	if (!entry || entry.stem) {
		out.skip(
			`the node \`${node}\` grows from a branch of this repo, fetched above: no parent to fetch`,
		);
		return 0;
	}
	const branch = entry.stemBranch ?? 'main';
	const remote = git(root, ['remote', 'get-url', 'stem']);
	let source: string;
	try {
		source = remote === undefined ? stemUrl(config.stem) : 'stem';
	} catch (err) {
		out.fail(err instanceof Error ? err.message : String(err));
		return 1;
	}
	if (!fetch([source, `+refs/heads/${branch}:refs/remotes/stem/${branch}`])) {
		return 1;
	}
	out.pass(
		`stem/${branch} from ${remote === undefined ? source : `the stem remote (${remote})`}`,
	);
	return 0;
}
