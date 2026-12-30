/** MyProblem MCP surface. Public projection for reads and scoped, private drafts for writes. */
import { createMcpDraft, listPublicPosts, REGIONS } from "../lib/gitTipStore.mjs";
import { convertPii } from "../lib/piiConvert.mjs";

const AUDIENCE = "myproblem-intake";
const SCOPE = "myproblem.tickets.write";
const WRITE_TOOL = "create_draft_ticket";
const READ_TOOL = "list_public_posts";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const TOKEN = /^Bearer (ctmcp_[a-zA-Z0-9_-]{43})$/i;
const tools = [
  {
    name: READ_TOOL,
    description: "List redacted summaries already published to MyProblem’s public board.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: { limit: { type: "integer", minimum: 1, maximum: 100 } },
    },
  },
  {
    name: WRITE_TOOL,
    description: "Save a private draft ticket for review. Requires a MyProblem write grant.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object", additionalProperties: false, required: ["region", "request_id", "title", "description"],
      properties: {
        region: { type: "string", enum: REGIONS },
        request_id: { type: "string", format: "uuid" },
        title: { type: "string", minLength: 1, maxLength: 160 },
        description: { type: "string", minLength: 1, maxLength: 2400 },
      },
    },
  },
];

async function resolveWriteGrant(token) {
  const key = process.env.RELAY_MYPROBLEM_GRANT_KEY?.trim();
  if (!key || !process.env.MYPROBLEM_MCP_IDEMPOTENCY_KEY?.trim()) return { unavailable: true };
  try {
    const response = await fetch("http://127.0.0.1:8790/mcp/internal/myproblem-grant", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(3000),
      headers: { "Content-Type": "application/json", "X-Relay-Grant-Key": key },
      body: JSON.stringify({ token, repo: AUDIENCE }),
    });
    if (!response.ok) return { unavailable: true };
    return await response.json();
  } catch {
    return { unavailable: true };
  }
}

export async function dispatchMcp(body, authorization, { resolveGrant = resolveWriteGrant } = {}) {
  const id = body?.id ?? null;
  const error = (status, code, message) => ({ status, body: { jsonrpc: "2.0", id, error: { code, message } } });
  const result = (data) => ({ status: 200, body: { jsonrpc: "2.0", id, result: data } });
  const output = (data) => result({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
  const validId = id === null || typeof id === "number" || typeof id === "string";
  if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string" || !validId) {
    return error(400, -32600, "Invalid request");
  }
  if (body.method === "notifications/initialized") return { status: 202 };
  if (body.method === "initialize") {
    return result({
      protocolVersion: body.params?.protocolVersion === "2025-11-25" ? "2025-11-25" : "2025-06-18",
      capabilities: { tools: {} }, serverInfo: { name: AUDIENCE, version: "1.0.0" },
    });
  }
  if (body.method === "ping") return result({});
  if (body.method === "tools/list") return result({ tools });
  if (body.method !== "tools/call") return error(200, -32601, "Unknown method");
  const { name, arguments: args = {} } = body.params || {};
  if (!args || typeof args !== "object" || Array.isArray(args)) return error(200, -32602, "Invalid arguments");

  if (name === READ_TOOL) {
    const limit = args.limit ?? 25;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || Object.keys(args).some((k) => k !== "limit")) {
      return error(200, -32602, "Invalid list limit");
    }
    const posts = listPublicPosts().slice(0, limit).map(({ title, region }) => ({
      title: convertPii(String(title)).text, region,
    }));
    return output({ posts });
  }
  if (name !== WRITE_TOOL) return error(200, -32602, "Unknown tool");

  const token = typeof authorization === "string" ? TOKEN.exec(authorization.trim())?.[1] : null;
  if (!token) return error(401, -32001, "MyProblem write grant required");
  const grant = await resolveGrant(token);
  if (grant.unavailable) return error(503, -32002, "MyProblem write authorization is unavailable");
  if (!grant.active || grant.repo !== AUDIENCE || grant.scope !== SCOPE || grant.tool !== WRITE_TOOL
      || typeof grant.account !== "string" || !grant.account) {
    return error(403, -32001, "MyProblem write scope required");
  }
  const { region, request_id: requestId, title, description } = args;
  if (!REGIONS.includes(region) || typeof requestId !== "string" || !UUID.test(requestId)
      || typeof title !== "string" || !title.trim() || title.length > 160
      || typeof description !== "string" || !description.trim() || description.length > 2400
      || Object.keys(args).some((k) => !["region", "request_id", "title", "description"].includes(k))) {
    return error(200, -32602, "Region, request UUID, title, and description are required");
  }
  const idempotencyKey = process.env.MYPROBLEM_MCP_IDEMPOTENCY_KEY?.trim();
  if (!idempotencyKey) return error(503, -32002, "MyProblem write authorization is unavailable");
  const draft = createMcpDraft(region, { account: grant.account, requestId, title, description, idempotencyKey });
  if (!draft) return error(503, -32002, "Regional ticket storage is unavailable");
  if (draft.invalid) return error(200, -32602, "Title and description must contain usable text");
  if (draft.conflict) return error(409, -32003, "Request ID already used with different draft content");
  return output(draft);
}
