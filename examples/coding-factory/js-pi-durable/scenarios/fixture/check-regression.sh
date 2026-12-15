#!/bin/sh
set -eu

node --test

original=$(mktemp -d)
trap 'rm -rf "$original"' EXIT
git checkout-index --all --prefix="$original/"
git show baseline:src/books.ts > "$original/src/books.ts"
echo "Running the same tests against the original book list"
if (cd "$original" && node --test); then
  echo "The tests also passed without the fix" >&2
  exit 1
fi
