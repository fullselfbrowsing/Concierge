---
phase: 16-voyza-migration-and-candidate-verification
plan: '01'
completed: 2026-12-11
requirements-completed: [VYZ-02, VYZ-03, EVD-01, EVD-02, EVD-03]
---

# Voyza migration and exact candidate

Voyza's voice hook now starts one public Concierge Realtime session. The app
supplies page context, authenticated host tools and checkout policy. The old
catalog and batch loops, standalone speech coordinator, and provider error
classification moved into Concierge.

The consumer diff is in the isolated `concierge-realtime-v0.5` worktree based
on `eebb15a7a` with migration commit `eb9d85a6ab398d6f6dd5ad502352e6f2d7868fa2`. The optional ElevenLabs modes use server configuration.
OpenAI voice is the default.
