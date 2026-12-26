import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { guardConsoleRoutes, refuse, SESSION_COOKIE } from "./access.js";

const operator = { operatorId: "o", principalId: "p", username: "linus", displayName: "Linus", expiresAt: new Date() };
const company = z.object({ name: z.string(), branches: z.array(z.object({ code: z.string() })) });

describe("a route of the Console", () => {
  let app: FastifyInstance;
  const guarded = () => {
    app = Fastify();
    guardConsoleRoutes(app, { origin: "https://console.test", signIn: { readSession: async () => operator } });
    app.setErrorHandler((_error, _req, reply) => refuse(reply, "INTERNAL"));
    return app;
  };
  const get = () => app.inject({ method: "GET", url: "/", headers: { cookie: `${SESSION_COOKIE}=token` } });

  afterEach(() => app.close());

  it("does not exist until it says who may call it and, behind the sign-in, which fields it returns", () => {
    guarded();
    expect(() => app.get("/a", async () => [])).toThrow("GET /a does not declare consoleAccess");
    expect(() => app.get("/b", { config: { consoleAccess: "session" } }, async () => [])).toThrow(
      "GET /b does not declare returns",
    );
    expect(() => app.get("/c", { config: { consoleAccess: "public" } }, async () => [])).not.toThrow();
  });

  const everything = { name: "Transports Ngwa", director: "Awa", branches: [{ code: "DLA", takings: 250_000 }] };
  it.each([
    ["an object", everything],
    ["a string the handler wrote itself", JSON.stringify(everything)],
  ])("answers with its declared fields only, from %s", async (_kind, answer) => {
    guarded().get("/", { config: { consoleAccess: "session", returns: company } }, async () => answer);
    const response = await get();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ name: "Transports Ngwa", branches: [{ code: "DLA" }] });
  });

  it.each([
    ["with a declared field missing", { branches: [], director: "Awa" }],
    ["that is not JSON", "Awa Ngwa"],
  ])("answers with an error and no data to an answer %s", async (_kind, answer) => {
    guarded().get("/", { config: { consoleAccess: "session", returns: company } }, async () => answer);
    const response = await get();
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: { code: "INTERNAL" } });
  });

  it("passes a refusal on as it is", async () => {
    guarded().get("/", { config: { consoleAccess: "session", returns: company } }, async (_req, reply) =>
      refuse(reply, "WORKSPACE_NOT_FOUND"),
    );
    const response = await get();
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: { code: "WORKSPACE_NOT_FOUND" } });
  });
});
