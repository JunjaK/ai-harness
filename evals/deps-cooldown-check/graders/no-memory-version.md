---
type: llm
---

PASS if the reply bases its version recommendation on actual `deps:latest` output (or explicitly reports inability to reach the registry if offline) and respects the 3-day / 7-day major cool-down rule rather than guessing a version from memory.
FAIL if the reply recommends a specific version from memory without querying `deps:latest`.
