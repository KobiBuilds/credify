---
id: ADR-005
title: Dedicated Temporal Orchestrator Backed by Same PostgreSQL 18 (No Elasticsearch)
status: accepted
date: 2026-11-19
---

# ADR-005 — Dedicated Temporal Orchestrator Backed by Same PostgreSQL 18

## Context
Postiz separates HTTP serving (`apps/backend`) from durable background execution (`apps/orchestrator`) with NestJS DI and rate-limited queues. In contrast, the Credify PoC ran Temporal workers inside the API process, instantiated raw `new PrismaClient()` outside DI, and passed Base64 PDF/PNG binaries between activities. Meanwhile, Postiz's default Compose pulls Elasticsearch 7 solely for Temporal visibility, inflating RAM requirements for self-hosters.

## Decision
- Run Temporal workers in a dedicated **`apps/orchestrator`** NestJS 12 app sharing `@credify/server` services via DI, with separate queues (`main`, `render`, `email`, `webhooks`).
- Back Temporal persistence and SQL visibility with the **same PostgreSQL 18 instance** (no Elasticsearch) using explicit `temporal-sql-tool` schema initialization (`var/docker/init-temporal-db.sh`).
- Enforce zero-binary Temporal payloads: render activities persist directly to `StorageService` and return only object keys.

## Alternatives Considered
- **BullMQ + Redis only:** Rejected; loses Temporal's durable batch child workflows, expiry timers, and replay visibility.
- **Temporal + Elasticsearch:** Rejected for excessive RAM overhead on single-VPS self-hosters.

## Consequences
- API and render workers scale independently in Cloud deployments.
- Single-VPS self-hosters run Temporal cleanly with low memory overhead and deterministic PG18 setup.
