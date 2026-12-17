---
name: test-a-change
description: Prove the change before submitting a commit.
---

1. Find the relevant code using the evidence and triage summary.
2. Change the code, and add or update one test that fails without your change.
3. Run the repository's tests and make them pass.
4. Commit everything with git (one commit, a short message naming the issue).
5. Call submit_fix with outcome "change_submitted" and the test command you ran.
