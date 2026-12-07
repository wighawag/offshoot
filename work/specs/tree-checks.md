---
title: The template tree's checks as `offshoot tree` verbs
type: spec
status: accepted
created: 2026-12-06
---

## Why

A tree of templates built with offshoot-fanout (every node a repo or branch that merges from its `stem`) keeps two lists per node, `.offshoot-omissions` (the stem's files it does not carry) and `.offshoot-divergences` (the stem's files it modifies, each with its reason), and checks them with scripts copied byte for byte into every node: about 2,550 lines in 40 nodes, measured 2026-12-06 in wighawag's tree. Every fix to a check is a cascade over the whole tree, and two stale copies already exist. These verbs are those scripts, moved into the package every node already installs, so a fix is a version bump. Decided with the tree's maintainer on 2026-12-06 (jolly-roger `work`, `docs/plans/template-tree-review.md`, TR7).

## The verbs

- `offshoot tree check [omissions|divergences|drift|imports] [<stem ref>...]`: one check, or with no name every check the config lists, in the config's order (a first argument that is not a check's name but resolves to a commit is a stem ref).
- `offshoot tree fetch-stems`: fetches what the checks compare against into a clone that lacks it (a CI checkout: one commit of one branch). Every branch of `origin` with its whole history, then the parent's branch into `refs/remotes/stem/<branch>` when the node is fed from another repo (from the `stem` remote if the clone has one, else the config's `stem` over https).
- `offshoot tree apply-omissions`: removes every path `.offshoot-omissions` lists (the resolution of the modify/delete conflict a cascade meets), after validating the whole list (a literal relative path inside the repo, never a pattern); a bad entry stops it with nothing removed. During a merge it then runs the configured checks against `MERGE_HEAD`.

The checks:

- **omissions**: every listed path is absent (offline), and every path the node dropped from a stem (present in the stem, absent here, present at the merge base) is listed; a directory entry covers what is under it.
- **divergences**: every shared file the working tree modifies (differs from every stem that has it, against the stem commit last merged) is listed with a reason in the list's last `[branch]` section, and every listed file still differs. A list equal to a stem's byte for byte is the stem's, carried by cascade: nothing is checked.
- **drift**: no shared file is an OLD version of a stem's (a blob that stem's history held at that path, other than the version the last merge brought), which is what a merge resolved "ours" leaves behind.
- **imports**: every relative or `#` import under the configured roots names a file that exists, read with the checked package's own TypeScript scanner (`ts.preProcessFile`; offshoot does not depend on TypeScript), `#` specifiers resolved through that package's `imports`, a bundler's query (Vite's `?raw`, `?url`) read as no part of the path, a missing target git ignores (as written when it names a file kind such as `.json` or `.ts`, a `.js` also as the `.ts` it may mean, else in any spelling it may have on disk) read as a build step's output, not a dangling import.

## The stems

In this order: refs on the command line; else `OFFSHOOT_STEM_REFS` (space separated); else the node's stems in `fanout.config.json` on the `offshoot` branch (local, or `origin/offshoot` when that is newer), the node being the divergence list's last `[branch]` marker, else `main`: an in-repo stem is that branch (local or `origin`, the newer), a cross-repo one `stem/<stemBranch>`. During a merge, `MERGE_HEAD` replaces the stem it is a newer version of (with refs on the command line, omissions and drift use those refs only, as the scripts did). At the root (`"stem": null`) there is nothing to compare: nothing is checked, but a list entry there is an error.

## The config

A `tree` section in `offshoot.config.json` (or any `offshoot.config.*`), the same at every node so it cascades without conflict:

```json
{
	"tree": {
		"checks": ["omissions", "divergences", "drift", "imports"],
		"imports": {"package": "web", "roots": ["src", "test", "e2e"]}
	}
}
```

Every key is optional: `checks` defaults to all four, `imports` to `{"package": "web", "roots": ["src", "test", "e2e"]}`, `omissions.list` and `divergences.list` to `.offshoot-omissions` and `.offshoot-divergences`; `imports.skipDirs` adds directory names never walked. offshoot never copies its config into a generated project, so a scaffolded project has no `tree` section and every verb has nothing to do there.

## Exit codes

- `0`: done, and the output says how much was checked (a count, so a pass over nothing is visible as one).
- `1`: a check failed, or inside a node it could not compare (the stem is not here: the message names `pnpm exec offshoot tree fetch-stems`).
- `2`: nothing done, and why: no `tree` section, the check not in `checks`, no list of its own, the root.

`tree check` with no name: `1` if any check failed, else `0` if any ran, else `2`.

## Not here

Which checks a tree turns on, its CI and its `exclude` are the tree's. The verbs read only git and the files named above, so they work in the middle of a conflicted merge, with no install beyond offshoot itself (and TypeScript for `imports`).
