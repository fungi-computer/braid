import { expect, it } from "vitest";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as S from "effect/Schema";
import {
  GuestThrew,
  SandboxBusy,
  type Sandbox,
} from "@fungi.computer/mycelium";
import {
  CODE_THROWN_MESSAGE_LIMIT,
  executeCode,
} from "../src/code-execution.js";
import { codeNodeSchema } from "../src/schema.js";

const node = S.decodeUnknownSync(codeNodeSchema)({
  id: "copy",
  kind: "code",
  source: "return await env.INPUT.read({});",
  input: {
    type: "object",
    properties: { name: { type: "string" } },
    required: ["name"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: { name: { type: "string" } },
    required: ["name"],
    additionalProperties: false,
  },
  values: { name: { literal: "Garden" } },
});

it("exposes only copied mapped JSON and forwards the host budget unchanged", async () => {
  const input = { name: "Garden" };
  const sandbox: Sandbox = {
    execute: async (request) => {
      expect(request.timeoutMs).toBe(17003);
      expect(request.executionId).toBe("run:copy:0");
      expect(request.code).toBe(node.source);
      expect(Object.keys(request.bindings)).toEqual(["INPUT"]);
      expect(Object.keys(request.bindings.INPUT ?? {})).toEqual(["read"]);
      const read = request.bindings.INPUT?.read;
      expect(read).toBeDefined();
      if (!read) throw new Error("missing input capability");
      const first = await read({});
      expect(first).toEqual(input);
      expect(first).not.toBe(input);
      expect(await read({})).not.toBe(first);
      expect(() => read({ name: "host" })).toThrow();
      return first;
    },
  };
  expect(
    await Effect.runPromise(
      executeCode({ sandbox, timeoutMs: 17003 }, node, "run:copy:0", input),
    ),
  ).toEqual({ kind: "complete", ports: { name: "Garden", after: true } });
});

const run = (failure: GuestThrew | SandboxBusy) =>
  Effect.runPromise(
    executeCode(
      {
        sandbox: {
          execute: () => {
            throw failure;
          },
        },
        timeoutMs: 17003,
      },
      node,
      "run:copy:0",
      { name: "Garden" },
    ),
  );

it("carries the Team's own thrown text with the closed refusal, never source or input", async () => {
  expect(
    await run(
      new GuestThrew({ name: "Error", message: "Garden report is missing" }),
    ),
  ).toEqual({
    kind: "refused",
    code: "guest_exception",
    message: "Garden report is missing",
  });
});

it("keeps a specific error name, since it says what kind of failure it was", async () => {
  expect(
    await run(
      new GuestThrew({ name: "TypeError", message: "x is not a function" }),
    ),
  ).toEqual({
    kind: "refused",
    code: "guest_exception",
    message: "TypeError: x is not a function",
  });
});

it("bounds the thrown text and drops control characters", async () => {
  const outcome = await run(
    new GuestThrew({ name: "Error", message: `a\u0000b\n${"x".repeat(1000)}` }),
  );
  if (!("message" in outcome)) throw new Error("expected a thrown message");
  expect(outcome.message.length).toBe(CODE_THROWN_MESSAGE_LIMIT);
  expect(outcome.message).toMatch(/^a b /u);
  expect(outcome.message).not.toMatch(/\p{Cc}/u);
});

it("never repeats a platform failure or an empty throw as the Team's text", async () => {
  expect(
    await run(
      new GuestThrew({
        name: "Error",
        message: "internal host detail",
        transportMessage: '{"v":1}',
      }),
    ),
  ).toEqual({ kind: "refused", code: "guest_exception" });
  expect(await run(new GuestThrew({ name: "Error", message: "" }))).toEqual({
    kind: "refused",
    code: "guest_exception",
  });
  expect(await run(new SandboxBusy({ capacity: 2, waitedMs: 5000 }))).toEqual({
    kind: "refused",
    code: "sandbox_failed",
  });
});

it("returns a closed refusal for sandbox contention without retrying", async () => {
  let calls = 0;
  const sandbox: Sandbox = {
    execute: () => {
      calls++;
      return Promise.reject(new SandboxBusy({ capacity: 2, waitedMs: 5000 }));
    },
  };
  expect(
    await Effect.runPromise(
      executeCode({ sandbox, timeoutMs: 17003 }, node, "run:copy:0", {
        name: "Garden",
      }),
    ),
  ).toEqual({ kind: "refused", code: "sandbox_failed" });
  expect(calls).toBe(1);
});

it("logs why the sandbox failed when a refusal carries only the closed code", async () => {
  const logged: unknown[] = [];
  const outcome = (cause: Error) =>
    Effect.runPromise(
      executeCode(
        { sandbox: { execute: () => Promise.reject(cause) }, timeoutMs: 17003 },
        node,
        "run:copy:0",
        { name: "Garden" },
      ).pipe(
        Effect.provide(
          Logger.layer([
            Logger.make((entry) => {
              logged.push(entry.message);
            }),
          ]),
        ),
      ),
    );
  // A sandbox module that does not load rejects execute with a plain error.
  class ModuleLoadFailed extends Error {
    override name = "ModuleLoadFailed";
  }
  expect(
    await outcome(new ModuleLoadFailed("sk-live secret in a loader message")),
  ).toEqual({ kind: "refused", code: "sandbox_failed" });
  expect(logged).toHaveLength(1);
  const line = JSON.stringify(logged[0]);
  expect(line).toContain("code_sandbox_failed");
  expect(line).toContain('"tag":"Unknown"');
  expect(line).toContain("ModuleLoadFailed");
  expect(line).toContain("run:copy:0");
  expect(line).not.toContain("sk-live");

  logged.length = 0;
  expect(
    await outcome(new GuestThrew({ name: "Error", message: "Garden" })),
  ).toEqual({ kind: "refused", code: "guest_exception", message: "Garden" });
  expect(logged).toEqual([]);
});
