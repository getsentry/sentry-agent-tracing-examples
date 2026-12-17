---
name: prove-regression
description: Check the proposed test against the original code.
---

Read the diff with `git show`, read the code around it, and run the tests. Keep the checkout read-only and never commit. Check the regression in one bash call. Start with `set -e; tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT; git checkout-index --all --prefix="$tmp/"`. Only in that copy, restore the implementation from before the first fix while keeping the new tests. Install any dependencies the tests need there. Run the tests in a shell conditional and inspect the output. Only a failure for the reported reason proves the regression. Report setup errors and unrelated failures.
