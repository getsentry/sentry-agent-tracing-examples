# How Lauren Tan builds verification loops, and what this repo takes

Researched 2026-12-06. Lauren Tan (handle "poteto") is a Cursor engineer and the author of the pstack skill pack. **VERIFIED** means the primary text was read. **REPORTED** means it came from a mirror, a summary or an auto-caption transcript.

## Her approach

1. **Verification is the bottleneck, so the agent proves its own work.** X posts: ["The bottleneck with agents is verification"](https://x.com/poteto/status/2058975157503570132) (2026-05-25), and ["The Complete Guide to pstack Pt. 1"](https://x.com/poteto/status/2094457600259842065) (2026-08-31), which calls a verification skill "critical infrastructure". REPORTED, read through mirrors.
2. **Each project gets its own verify skill, executed before it is handed over.** Written for an agent reading it cold, with sections Launch, Doctor, Drive, Evidence, Cleanup, Helpers, plus a feature map: one file per feature with how a user reaches it, how to drive it, and the end state that proves it. "A generated skill that was never executed is a draft, not a deliverable." `pstack-create-verification-skill`, added 2026-07-12 in [cursor/plugins#150](https://github.com/cursor/plugins/pull/150). VERIFIED.
3. **Mechanical steps go in a small script or CLI; the agent keeps the judgment.** `pstack-principle-build-the-lever` and [guide page 6](https://github.com/cursor/plugins/blob/93b916d4a1e806507e22f4716b352fa91f2b227e/pstack/docs/guide/06-verify-and-ship.md) (2026-11-16). VERIFIED.
4. **The feature map goes stale, so a maintenance pass re-checks it.** It reads source per feature, drives every feature live, ends `clean`, `changed` or `blocked`, edits only the verification files, and reports app bugs instead of editing docs to hide them. `pstack-maintain-verification-skill` ([#151](https://github.com/cursor/plugins/pull/151), 2026-07-12). VERIFIED.
5. **A check never seen failing proves nothing, and a found bug stays a finding.** `pstack-create-formal-verification-skill` ([#709](https://github.com/cursor/plugins/pull/709), 2026-10-18), `pstack-principle-test-behavior-not-implementation`. VERIFIED.
6. **The agent that judges a change never wrote it.** A fresh verifier per PR posts `PASS`, `PASS+NOTES` or `FAIL`. `pstack-poteto-mode/playbooks/shipping.md`. VERIFIED.
7. **A loop needs a pass/fail finish condition and a fixed harness.** "Inconclusive is not a pass." `playbooks/hillclimb.md`, `playbooks/autonomous-run.md`. VERIFIED.
8. **Fix a repeated mistake at the strongest level that works:** architecture, then types or lint, then tests, docs last. Keep a table pairing each rule with what enforces it. `pstack-correct`, `pstack-principle-encode-lessons-in-structure`. VERIFIED.

## Her wording where it matters (VERIFIED)

- **Doctor:** "one read-only check that answers 'is this instance worth driving?'"
- **Launch:** "Ready means usable, not just that a process answers."
- **Evidence:** "exercise the real user path, not internal setters or test-only endpoints"; "mocks only where a production boundary already isolates the external system."
- **Cleanup:** "kill what you started." Evidence survives cleanup at a named location.
- **Feature files:** "Never weaken the journey to make it pass."
- **Stand-ins:** "list every setup step the stand-in did that the target will not."

## What this repo already matched

Real entry points enforced by `turn-is-one-trace`; capture from outside the process; mocks only at the HTTP boundary (emulate, with `mockModel()` rejected); emulate's gaps listed; visible gaps kept as expected failures; the ledger lint; a live run on the real target; `content-on-elsewhere`; checker tests on real captures.

## What this repo took (2026-12-06)

| Change | Where |
| --- | --- |
| `inconclusive` result: a check with nothing to look at never passes | [`contracts.md`](../../system/contracts.md) |
| `opted-in-sends`, paired with `opted-out-sends-nothing` | [`privacy.md`](../../system/privacy.md) |
| `doctor`, a "did it happen" step, recorded-call checks, `runs/` kept as evidence | [`checker.md`](../../system/checker.md) §5 |
| Every required check seen failing on real data | `checker.md` §7 |
| `maintain` pass: drift, harness gap or broken cell; `clean`, `changed` or `blocked` | `checker.md` §8 |
| CI uploads `runs/<cell>/` as an artifact | `checker.md` §6 |
| Steps end on a "done when" check; independent verifier posts `PASS`/`PASS+NOTES`/`FAIL`; live run records the commit | [`README.md`](../../system/README.md) |
| Fixed cell README sections, modelled on her feature files | `README.md` |
| Rules and what enforces them | `README.md` |

## What does not carry over

- **UI driving:** a cell's output is telemetry, so the capture is the evidence.
- **Daily maintenance:** live runs cost money and there are no CI secrets, so `maintain` runs when something changes.
- **Formal verification:** the repo owns no concurrent protocol.
- **Hill-climbing:** there is no single metric; climbing pass counts would reward hiding gaps.
- **A separate verify skill:** the root `AGENTS.md` points agents at `docs/system/README.md`, whose steps and the checker CLI do that job. A second copy would drift.

## NOT FOUND

- A cursor.com blog post by her (searched 2026-12-06).
- Video or transcript of her Compile London talk "I Shipped 2,000 PRs Last Month".
- Anything from her dated after 2026-11-16.
