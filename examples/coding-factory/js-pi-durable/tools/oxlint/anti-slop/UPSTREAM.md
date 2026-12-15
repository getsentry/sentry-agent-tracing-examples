# Effect rules for Oxlint

The [RatStack Effect plugin](https://github.com/joelhooks/rat-stack/tree/d517135bacc49a092072bcbb75df95fd63b89f3a/tools/oxlint/anti-slop/effect) extends [Dillon Mulroy’s anti-slop](https://github.com/dmmulroy/anti-slop/tree/c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b). This directory contains the unmodified Effect entry point, nine rules and their two shared modules. Upstream tests and the generic plugin are omitted. The two MIT licenses are included.

When updating, compare the pinned version with the new plugin and rerun the factory lint check. The service import rule checks relative imports only.
