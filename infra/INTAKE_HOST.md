# Intake host

Public realtime is **Linode Ergo IRC on `pub1.relaygateway.net`** (park `/chat`, Cleverchat IRC bridge). Private / capability-gated ticket intake (`workers/intake/server.mjs` on `:8787`) is a **premium** path hosted on **Linode `pub1`** — not on any cloudspace/Kubernetes cluster.

*(Historical note: the former Rackspace Spot cloudspace `myproblem-intake` in `us-east-iad-1` was deleted 2026-11-26.)*

| Field | Current value |
|-------|---------------|
| Host | Linode **`pub1`** (`pub1.relaygateway.net`, `172.234.148.70`) |
| Public host | `https://intake.myproblem.app` → `pub1` |
| Auth | UUID capability; `REQUIRE_TICKET_CLAIM=1` |
| Commit worker | `workers/intake/server.mjs` (`:8787`) |
| Clevertree Chat host | `pub1` systemd + Caddy (`clevertree-chat` `docs/irc-backbone.md`) |

## MCP route and write grants

Publish only the exact `/mcp` route on Intake. `myproblem.app/api/mcp` can forward to that route. `initialize`, `tools/list`, and `list_public_posts` are anonymous. The list uses only redacted, published summaries and omits ticket identifiers and claims. It does not initialize Git worktrees.

`create_draft_ticket` accepts a Relay bearer issued for `myproblem-ticket-write` after phone approval. It requires the `myproblem.tickets.write` scope and the `myproblem-intake` audience. Supply a stable request UUID, region, title, and description. Intake writes a private draft to the existing regional Git worktree and returns a receipt. It does not mint a share link, publish the draft, or return a ticket capability. Reusing the same request UUID for the same account and region returns the same draft receipt. A changed payload returns a conflict.

Set `RELAY_MYPROBLEM_GRANT_KEY` to the same independent secret on the colocated Chat Host and Intake worker. It authorizes loopback validation only. Set a persistent private `MYPROBLEM_MCP_IDEMPOTENCY_KEY` on Intake to preserve draft replay across restarts. Do not share either value with clients or commit it. Writes fail closed without those settings or the existing regional Git worktrees. Use the private GitLab regional origins and the established Intake publisher setup.
