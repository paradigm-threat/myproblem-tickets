import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "myproblem-mcp-"));
after(() => rmSync(root, { recursive: true, force: true }));
process.env.TICKETS_REGIONS_ROOT = root;
process.env.MYPROBLEM_MCP_IDEMPOTENCY_KEY = "fixture-only";
const { dispatchMcp } = await import("./mcp.mjs");
const region = join(root, "georgia");
const publicId = randomUUID();
const token = "Bearer ctmcp_" + "x".repeat(43);
const grant = {
  active: true, account: "fixture-writer", repo: "myproblem-intake",
  scope: "myproblem.tickets.write", tool: "create_draft_ticket",
};
const draft = {
  region: "georgia", request_id: randomUUID(), title: "Draft fixture",
  description: "Please contact draft@example.test for details.",
};
const rpc = (name, args) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
const git = (...args) => execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: region, encoding: "utf8" }).trim();

test("anonymous discovery and public summaries do not initialize regional repositories or expose capabilities", async () => {
  const list = await dispatchMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(list.body.result.tools.find((t) => t.name === "list_public_posts").annotations.readOnlyHint, true);
  const empty = await dispatchMcp(rpc("list_public_posts"));
  assert.deepEqual(empty.body.result.structuredContent, { posts: [] });
  assert.deepEqual(readdirSync(root), []);
  mkdirSync(join(region, "public"), { recursive: true });
  writeFileSync(join(region, "public", publicId + ".json"), JSON.stringify({
    ticket_uuid: publicId, title: "Public fixture", region: "georgia", claim: "private", evidence: ["private"],
  }));
  const published = await dispatchMcp(rpc("list_public_posts"), "Bearer irrelevant");
  assert.deepEqual(published.body.result.structuredContent, { posts: [{ title: "Public fixture", region: "georgia" }] });
  assert.equal((await dispatchMcp(rpc("get_ticket", { id: publicId }))).body.error.message, "Unknown tool");
});

test("writes fail before committing when authorization is missing, wrong, or the store is unavailable", async () => {
  const msg = rpc("create_draft_ticket", draft);
  assert.equal((await dispatchMcp(msg)).status, 401);
  for (const fields of [{ active: false }, { repo: "clevos-music" }, { scope: "inbox.mail.read" }]) {
    assert.equal((await dispatchMcp(msg, token, { resolveGrant: async () => ({ ...grant, ...fields }) })).status, 403);
  }
  assert.equal((await dispatchMcp(msg, token, { resolveGrant: async () => ({ unavailable: true }) })).status, 503);
  assert.equal((await dispatchMcp(msg, token, { resolveGrant: async () => grant })).status, 503);
  assert.deepEqual(readdirSync(region), ["public"]);
});

test("an approved writer commits one scrubbed draft without publishing or exposing a claim", async () => {
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.test");
  git("config", "commit.gpgsign", "false");
  git("commit", "--allow-empty", "-m", "init");
  writeFileSync(join(region, "staged.txt"), "unrelated staged change");
  git("add", "staged.txt");
  const msg = rpc("create_draft_ticket", draft);
  const opts = { resolveGrant: async () => grant };
  const accepted = await dispatchMcp(msg, token, opts);
  assert.deepEqual(accepted.body.result.structuredContent, {
    receipt: draft.request_id, region: "georgia", state: "draft", idempotent_replay: false,
  });
  const folders = readdirSync(join(region, "tickets"));
  assert.equal(folders.length, 1);
  assert.equal(JSON.stringify(accepted).includes(folders[0]), false);
  const tip = JSON.parse(readFileSync(join(region, "tickets", folders[0], "tip.json"), "utf8"));
  assert.equal(tip.live_slug, null);
  assert.equal(tip.intake, "draft");
  assert.match(tip.fields.description.value, /email withheld/);
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
  assert.equal(git("diff", "--cached", "--name-only"), "staged.txt");
  assert.equal((await dispatchMcp(msg, token, opts)).body.result.structuredContent.idempotent_replay, true);
  assert.equal((await dispatchMcp(rpc("create_draft_ticket", { ...draft, title: "Changed" }), token, opts)).status, 409);
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
  assert.deepEqual(readdirSync(join(region, "public")), [publicId + ".json"]);
});
