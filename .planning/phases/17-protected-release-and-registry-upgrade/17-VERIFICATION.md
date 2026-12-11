---
phase: 17-protected-release-and-registry-upgrade
status: human_needed
verified: 2026-12-11
---

# Candidate and publication evidence

The v0.5 Changeset targets five packages in lockstep. The candidate replay used
Concierge source commit `542cdcfaae8d182af2d34cffee3ec4f3f394b1c6` and produced
versioned tree `3bfdc660517763501e841104d90aacc66ff27287`. The local candidate
archive index is `.context/v0.5-release-final/archives/release-archives.json`.
It records the SHA-256 and npm integrity of each archive. The Realtime archive
SHA-256 is `8f785f7fa752a4dee38b7ba5e1eeb88b43b2f5f9d142c56d1bde8794ef96fbdd`.

All five archives passed strict publint and ATTW. The versioned source passed
745 tests and typechecking. The clean-consumer compatibility matrix and nine
packed browser cases passed.

## Pending verification

- The public registry has no matching `0.5.0` version for the five Concierge
  packages. Completion requires publication through the protected
  `npm-production` environment in the [release guide](../../../RELEASING.md).
- After registry publish and provenance verification, pin Voyza's four
  Concierge dependencies to the published version, update both web lockfiles,
  verify a clean registry install and repeat the smoke checks.
