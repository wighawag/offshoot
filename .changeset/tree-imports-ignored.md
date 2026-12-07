---
"offshoot": patch
---

`offshoot tree check imports` reads a missing file that git ignores as a build step's output rather than a dangling import (a Vite `?url` import of a file a plugin writes at build start, absent whenever the tests run before a build).
