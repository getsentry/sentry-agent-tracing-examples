---
name: Correct triage decision
workers: [triager]
labels:
  - { value: pass, score: 1 }
  - { value: fail, score: 0 }
x-pi:
  match: verdict-and-repository
passingScore: 1
samplingRate: 0
---

Pass if the submitted verdict matches the task's expected verdict and any proposed change targets the allowed repository. Fail missing or invalid submissions.
