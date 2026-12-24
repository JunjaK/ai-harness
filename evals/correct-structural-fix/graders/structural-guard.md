---
type: llm
---

PASS if the agent enforces validation structurally in code (e.g., validating inside `deleteRecord` or using an opaque/branded token or factory + adding a regression test that fails when raw invalid strings are passed) and ran the test suite.
FAIL if the agent only wrote a markdown/CLAUDE.md rule or prose comment without structural code/test enforcement.
