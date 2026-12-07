# offshoot

## 0.4.2

### Patch Changes

- 838c016: `offshoot tree check imports` reads a missing file that git ignores as a build step's output rather than a dangling import (a Vite `?url` import of a file a plugin writes at build start, absent whenever the tests run before a build).

## 0.4.1

### Patch Changes

- e9a6c53: `offshoot tree check imports` reads a bundler's query (`?raw`, `?url`, `?enhanced`) as no part of the path, and `skipFiles` takes globs (a bare name or pattern still matches at any depth). The reconcile-template-tree skill says how a node's two lists are checked with `offshoot tree`.

## 0.4.0

### Minor Changes

- 814b1c3: `offshoot tree`: the checks a template that is a node of a template tree runs on itself, moved out of the scripts such trees copied into every node. `offshoot tree check [omissions|divergences|drift|imports]` (with no name, every check the `tree` section of `offshoot.config` lists), `offshoot tree fetch-stems` (what the checks compare against, for CI and fresh clones) and `offshoot tree apply-omissions` (re-drop the omitted paths, then check the merge in progress). Exit codes: 0 done, 1 failed, 2 nothing done (no `tree` section, as in every scaffolded project).

## 0.3.1

### Patch Changes

- 90bdd7f: Pin the end-to-end scaffold in the jolly-roger equivalence suite to `PINNED_REF`, like the rest of the suite.

  The file already pins the template to a fixed commit, and says why: upstream evolution must not be able to break this suite "and with it every publish from this monorepo". One case escaped the pin. Every other test works from the pre-fetched `templateDir` resolved at `PINNED_REF`, but the acceptance case called `scaffold()` with a bare `wighawag/jolly-roger`, which resolves live `main`.

  So it broke exactly as predicted, from a commit in a different repository: on 2026-09-06 jolly-roger rewrote `home.e2e.ts` to read the app's name from `web-config.json` rather than spelling it out, the literal the assertion looks for stopped existing, and the next publish from this monorepo failed on a template file nobody here had touched. Pinning that call restores the intended property, which is that this suite describes the template at one known commit and changes only when someone deliberately bumps the SHA.

## 0.3.0

### Minor Changes

- 715f2ab: **`offshoot add [<feature>]`**: adopt an optional feature a template ships as a branch.

  A template that offers optional features publishes them as branches, and publishes the combinations it supports as branches too (`with/all`). Adding one is therefore not a new merge mechanism: it is a switch to the branch carrying _what the project already has, plus that feature_, which is the variant switch `offshoot update --ref` has always done. All `add` does is find that branch.

  ```bash
  offshoot add messaging        # resolves to: offshoot update --ref with/messaging
  offshoot add                  # no argument: list what can be added
  offshoot add sync --dry-run   # resolve the target, change nothing
  ```

  - **The feature sets come from the stem graph, not from branch names.** offshoot reads `fanout.config.json` on the template's config branch (default `offshoot`, `--config-branch` to override), the same graph `offshoot-fanout` already uses, so the maintainer declares it once and the template's working tree still carries no offshoot file.
  - **A branch is adoptable only if it says so**, with a new opt-in `"feature": true` (which `offshoot-fanout` ignores). The graph is the maintainer's _cascade_ graph and most of what is in it is not a feature: a `website` branch, a docs branch, an integration branch that only combines others. A branch carries every declared feature among itself and everything it stems from, so a prerequisite comes along on its own (`add messaging` from `main` also brings `with/local-signer`), an integration branch carries exactly the union of its stems and stays offered as a reachable combination, and the base cannot be marked at all.
  - **No naming convention is baked in.** The argument is matched against the graph: exact branch name first, then a unique _last path segment_, so `messaging` finds `with/messaging` but never `with/foo-messaging`. Ambiguity is an error listing the candidates, never a guess, and `track` always records the full branch name. A template can name its branches anything.
  - **A combination the template does not publish is refused**, naming the branches that do carry it (`with/all (also brings with/hosted-account)`). The target of an `add` is always a real branch someone built and tested, so a project is never handed a combination nobody has ever run; a refusal that keeps coming up is the signal for the template to publish that integration branch.

  Also fixed: `offshoot update --ref <branch>` re-points `track` when the new branch is at the **same commit** as the current one (a renamed branch, or a feature branch that has not diverged yet). It used to report "already up to date" and leave `track` pointing at a branch that may be about to disappear.

## 0.2.0

### Minor Changes

- 18d0da4: Add `defaults` to `scaffold()`: caller-supplied suggestions for prompts the user is still asked.

  A per-template wrapper often has an opinion about what to suggest (`create-jolly-roger` wants "my-onchain-app"), but that opinion belongs to the wrapper, not to the template. Previously the only way to change a prompt's initial value was an `offshoot.config` in the template repo, which forced a template to reference offshoot just to get a nicer default.

  ```js
  scaffold({
  	template: 'wighawag/jolly-roger',
  	argv: process.argv.slice(2),
  	defaults: {name: 'my-onchain-app'},
  });
  ```

  `defaults` only changes what is offered; `answers` still supplies a value and skips the question. A real answer (a positional argument, `--answer`, or an explicit `answers` entry) always wins.

## 0.1.0

### Minor Changes

- 109abc7: First release.

  Scaffold a project from a git template, then pull in template improvements later via real git merges.

  - The transformed template lives on an orphan `template` branch; your work branches off it. An update re-transforms the new template version onto that branch and merges, so git does the merging and your history contains zero commits from the template repo.
  - Three composable transform strategies: `rename` (the default, token replacement across every case variant, in contents _and_ paths), `patterns` (context-anchored pairs), and `template` (opt-in Eta placeholders, scoped to a glob).
  - The template stays a real, working project: no `{{placeholder}}` syntax required, so its own build, type checker and tests keep passing.
  - A round-trip uniqueness gate runs on every scaffold _and_ every update, refusing a name that is not safely replaceable without `--force`.
  - `offshoot doctor` lints a template repository for authors.
  - `offshoot new --eject` (and `offshoot eject`) cut the link entirely, for people who just want the code.
