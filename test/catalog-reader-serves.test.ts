import { expect, it } from "vitest";
import * as S from "effect/Schema";
import {
  catalogSchema,
  compile,
  decodeExecutionPlan,
  type WorkflowDefinition,
} from "../src/index.js";

/** Exactly what a catalog looks like today, field for field. */
const echo = {
  description: "Echo",
  input: {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
    additionalProperties: false,
  },
  effect: "read",
  approval: "none",
  requires: [],
  digest: "sha256:echo-v2",
} as const;
const served = { ...echo, serves: ["sha256:echo-v1"] };
/** Raw JSON: the schema under test, not this helper, decides which fields pass. */
const read = (methods: S.Json) =>
  S.decodeUnknownSync(catalogSchema)(
    { app_echo: { methods } },
    { onExcessProperty: "error" },
  );

it("takes a catalog whose method names the earlier digests it still serves", () => {
  expect(read({ echo })).toEqual({ app_echo: { methods: { echo } } });
  expect(read({ echo: served })).toEqual({
    app_echo: { methods: { echo: served } },
  });
  expect(read({ echo: { ...echo, serves: [] } })).toBeTruthy();
});

it("still refuses a field no reader here knows, and keeps the list bounded", () => {
  expect(() => read({ echo: { ...echo, reviewedBy: "nobody" } })).toThrow();
  expect(() =>
    read({
      echo: {
        ...echo,
        serves: Array.from({ length: 9 }, (_, index) => `d${String(index)}`),
      },
    }),
  ).toThrow();
  expect(() =>
    read({ echo: { ...echo, serves: ["x".repeat(129)] } }),
  ).toThrow();
});

it("takes a retained plan whose catalog carries it, so a run still reads", async () => {
  const definition: WorkflowDefinition = {
    format: "fungi.workflow/v1",
    title: "Echo",
    apps: { echo: { appId: "app_echo" } },
    input: {
      type: "object",
      properties: { value: { type: "string" } },
      required: ["value"],
    },
    nodes: [
      {
        id: "say",
        kind: "app",
        app: "echo",
        method: "echo",
        methodDigest: "sha256:echo-v2",
        values: { value: { template: "{{$input.value}}" } },
      },
    ],
    edges: [],
    output: { value: { node: "say", port: "value" } },
  };
  const compiled = await compile(
    definition,
    { app_echo: { methods: { echo: served } } },
    { echo: { appId: "app_echo", installationId: "installation-1" } },
  );
  expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
  if (!compiled.ok) return;
  await expect(decodeExecutionPlan(compiled.plan)).resolves.toBeTruthy();
});
