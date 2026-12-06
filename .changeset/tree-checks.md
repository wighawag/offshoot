---
'offshoot': minor
---

`offshoot tree`: the checks a template that is a node of a template tree runs on itself, moved out of the scripts such trees copied into every node. `offshoot tree check [omissions|divergences|drift|imports]` (with no name, every check the `tree` section of `offshoot.config` lists), `offshoot tree fetch-stems` (what the checks compare against, for CI and fresh clones) and `offshoot tree apply-omissions` (re-drop the omitted paths, then check the merge in progress). Exit codes: 0 done, 1 failed, 2 nothing done (no `tree` section, as in every scaffolded project).
