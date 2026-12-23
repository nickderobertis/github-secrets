# Changelog

## [2.0.1](https://github.com/nickderobertis/github-secrets/compare/v2.0.0...v2.0.1) (2026-12-23)


### Bug Fixes

* patch dependency advisories, install on Windows without unzip, and run the CLI benchmarks again ([#96](https://github.com/nickderobertis/github-secrets/issues/96)) ([5ac835d](https://github.com/nickderobertis/github-secrets/commit/5ac835df676a1cc420ee418635c76a49b4918597))

## [2.0.0](https://github.com/nickderobertis/github-secrets/compare/v1.0.5...v2.0.0) (2026-11-16)


### ⚠ BREAKING CHANGES

* **bitwarden:** a manifest `item` that relied on a case-insensitive or partial Bitwarden match now fails with an error listing the near-miss item names and IDs; set `item` to the exact item name or its ID.

### Features

* **bitwarden:** resolve manifest items by exact name only and reuse each item's saved ID ([#82](https://github.com/nickderobertis/github-secrets/issues/82)) ([0faf10c](https://github.com/nickderobertis/github-secrets/commit/0faf10c74498dd1f8e2b1264cce937f23d2fcbf7))


### Bug Fixes

* **test:** locate the gh-secrets binary under the current cargo layout ([#78](https://github.com/nickderobertis/github-secrets/issues/78)) ([4c31d28](https://github.com/nickderobertis/github-secrets/commit/4c31d2862165a0f42be50a8a4466a5f71811a02d))

## [1.0.5](https://github.com/nickderobertis/github-secrets/compare/v1.0.4...v1.0.5) (2026-10-13)


### Bug Fixes

* **hooks:** remove CI-duplicated pre-push checks ([#65](https://github.com/nickderobertis/github-secrets/issues/65)) ([2f018b7](https://github.com/nickderobertis/github-secrets/commit/2f018b73f1c732076d97e5e26a0c1d27db14d2f9))

## [1.0.4](https://github.com/nickderobertis/github-secrets/compare/v1.0.3...v1.0.4) (2026-10-12)


### Bug Fixes

* read private sandbox identities from configuration ([#59](https://github.com/nickderobertis/github-secrets/issues/59)) ([b0bcb6b](https://github.com/nickderobertis/github-secrets/commit/b0bcb6b5cc713353be002a3618cca19c0766896b))


### Performance

* **build:** build dev and test profiles without debuginfo ([#62](https://github.com/nickderobertis/github-secrets/issues/62)) ([d08c2d3](https://github.com/nickderobertis/github-secrets/commit/d08c2d3485ec618dd80d280c26c021792e76ab70))

## [1.0.3](https://github.com/nickderobertis/github-secrets/compare/v1.0.2...v1.0.3) (2026-06-11)


### Performance

* cut allocations, clones, and quadratic work in the engine hot paths ([#44](https://github.com/nickderobertis/github-secrets/issues/44)) ([56b184e](https://github.com/nickderobertis/github-secrets/commit/56b184e08c59c87e9822f1974edc94118ae2b711))

## [1.0.2](https://github.com/nickderobertis/github-secrets/compare/v1.0.1...v1.0.2) (2026-06-11)


### Bug Fixes

* stop empty release-please pr output from killing the release build ([#39](https://github.com/nickderobertis/github-secrets/issues/39)) ([012930e](https://github.com/nickderobertis/github-secrets/commit/012930ea4568cbd388916df351d414065dde4106))

## [1.0.1](https://github.com/nickderobertis/github-secrets/compare/v1.0.0...v1.0.1) (2026-06-11)


### Bug Fixes

* list supported selectors when a Bitwarden field selector is unknown ([#37](https://github.com/nickderobertis/github-secrets/issues/37)) ([b8698aa](https://github.com/nickderobertis/github-secrets/commit/b8698aa1dd27451e7c23ca7a2972c12a1c00386f))

## [1.0.0](https://github.com/nickderobertis/github-secrets/compare/v0.4.0...v1.0.0) (2026-06-11)


### ⚠ BREAKING CHANGES

* the profile-based command surface is gone and `manifest sync|list|init` are now top-level `sync`/`list`/`init`. The gh-secrets.json schema is unchanged. Stored credentials must be re-entered via `gh-secrets auth` (now encrypted).

### Features

* unify the CLI into one sync pipeline of capability-typed stores ([#32](https://github.com/nickderobertis/github-secrets/issues/32)) ([b826dc0](https://github.com/nickderobertis/github-secrets/commit/b826dc0e0179ec767001f93c41742ec3c0fab20e))

## [0.4.0](https://github.com/nickderobertis/github-secrets/compare/v0.3.0...v0.4.0) (2026-06-11)


### Features

* map source secret to differently-named/multiple destination names ([#30](https://github.com/nickderobertis/github-secrets/issues/30)) ([434200f](https://github.com/nickderobertis/github-secrets/commit/434200f9dfaa902cd8770da0b61a5482cc11543e))

## [0.3.0](https://github.com/nickderobertis/github-secrets/compare/v0.2.0...v0.3.0) (2026-06-11)


### Features

* add `source list` to enumerate the manifest's source (Bitwarden vault) ([#28](https://github.com/nickderobertis/github-secrets/issues/28)) ([01852fb](https://github.com/nickderobertis/github-secrets/commit/01852fb9d2a13f4e0bf691289ac14056f9dee9db))

## [0.2.0](https://github.com/nickderobertis/github-secrets/compare/v0.1.2...v0.2.0) (2026-06-11)


### Features

* list available secrets in the CLI (profile and manifest) ([#26](https://github.com/nickderobertis/github-secrets/issues/26)) ([b59f56e](https://github.com/nickderobertis/github-secrets/commit/b59f56ecaefb0dc9edd4f8c0c7cab7ba5fc0bd68))

## [0.1.2](https://github.com/nickderobertis/github-secrets/compare/v0.1.1...v0.1.2) (2026-06-10)


### Bug Fixes

* **install:** abort on Intel macOS instead of 404 on a missing asset ([#20](https://github.com/nickderobertis/github-secrets/issues/20)) ([171b117](https://github.com/nickderobertis/github-secrets/commit/171b1178a0ac856dffa204aaadc7a13b39f189f3))

## [0.1.1](https://github.com/nickderobertis/github-secrets/compare/v0.1.0...v0.1.1) (2026-06-10)


### Chores

* trigger initial automated release ([#17](https://github.com/nickderobertis/github-secrets/issues/17)) ([e5cee39](https://github.com/nickderobertis/github-secrets/commit/e5cee3975c163f84a6f396535bc7c0a65b864393))
