---
name: prove-regression
description: Check the proposed test against the original code.
---

Read the diff with `git show`, read the code around it, and run the tests. Keep the checkout read-only and never commit. Check the regression in one bash call. Start with `set -e; tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT; git checkout-index --all --prefix="$tmp/"`. Only in that copy, restore the implementation from before the first fix while keeping the new tests. Install any dependencies the tests need there. Run `if <test command>; then echo "Unexpected pass"; else echo "Tests exited $?"; fi` and read the full output. Judge the failure from the report. Test runners format errors differently, so do not grep for an exact error line. Only a failure for the reported reason proves the regression. Report setup errors and unrelated failures.
