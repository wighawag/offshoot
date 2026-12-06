---
"offshoot": patch
"offshoot-fanout": patch
---

`offshoot tree check imports` reads a bundler's query (`?raw`, `?url`, `?enhanced`) as no part of the path, and `skipFiles` takes globs (a bare name or pattern still matches at any depth). The reconcile-template-tree skill says how a node's two lists are checked with `offshoot tree`.
