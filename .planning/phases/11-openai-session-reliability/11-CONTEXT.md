# Phase 11: OpenAI Session Reliability — Context

**Gathered:** 2026-12-11

## Implementation decisions

Bind response and turn identity at creation against the acknowledged catalog. Recheck live stage admission at dispatch and distinguish request races from fatal session expiry.

## Requirements

OAI-01, OAI-02, VYZ-01
