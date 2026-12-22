import { expect, it } from "vitest";
import { z } from "zod";
import {
  defineAppBackend,
  defineAppMethod,
} from "@fungi.computer/agar/backend-definition";
import { buildAppApi } from "@fungi.computer/agar/backend-declaration";
import {
  accepts,
  catalogMethods,
  compile,
  parseProjection,
  type WorkflowDefinition,
} from "../src/index.js";

import { appMediaBrokerFailureSchema } from "../../darkroom/dist/app-media-contracts.js";
import { printsMethodApi } from "../../../apps/prints/test/platform-failure.fixture.mjs";
import printsCatalog from "../../../apps/trellis/test/fixtures/prints-catalog.json" with { type: "json" };

const variants = [
  { field: "code", value: "FUTURE_PLATFORM_FAILURE" },
  { field: "stage", value: "future_stage" },
  { field: "reason", value: "future_platform_failure" },
  { field: "provider", value: { category: "FutureProviderError", code: null } },
  {
    field: "provider",
    value: { category: "Error", code: null, reason: "future_provider_reason" },
  },
  {
    field: "provider",
    value: { category: "media_service", failure: "future_service_failure" },
  },
] as const;

function declared(
  failure: z.ZodType,
  {
    input = z.strictObject({ prompt: z.string() }),
    success = z.strictObject({ value: z.string() }),
    ownError = z.strictObject({
      error: z.enum(["app_missing", "app_invalid"]),
    }),
    effect = "read",
    requires = [],
    pending = false,
  }: {
    input?: z.ZodType;
    success?: z.ZodType;
    ownError?: z.ZodType;
    effect?: "read" | "write" | "external";
    requires?: readonly [] | readonly ["app.storage"];
    pending?: boolean;
  } = {},
) {
  const method = {
    description: "App-owned success and error, plus a platform refusal",
    effect,
    requires,
    input,
    output: z.union([success, ownError, failure]),
    handler: () => {
      throw new Error("Discovery must not execute a handler");
    },
  };
  return buildAppApi(
    defineAppBackend({
      methods: {
        run: pending
          ? defineAppMethod({ ...method, pending: true })
          : defineAppMethod(method),
      },
    }),
  );
}

const failure = {
  error: "HOST_FAILURE",
  message: "The platform could not complete this request.",
  stage: "provider",
  reason: "backend_error",
  retryable: false,
};

it.each(variants)(
  "keeps a future platform $field readable under the complete pinned Prints catalog ($value)",
  async (growth) => {
    const before = await catalogMethods(printsMethodApi().methods);
    expect(
      Object.fromEntries(
        Object.entries(before.methods).map(([name, method]) => [
          name,
          method.digest,
        ]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(printsCatalog.methods).map(([name, method]) => [
          name,
          method.digest,
        ]),
      ),
    );
    const reply = {
      ...failure,
      [growth.field === "code" ? "error" : growth.field]: growth.value,
    };
    expect(appMediaBrokerFailureSchema.parse(reply)).toEqual(reply);
    const method = before.methods.listModels;
    if (method === undefined) throw new Error("Prints did not emit listModels");
    expect(accepts(parseProjection(method.output), reply)).toBe(true);
    // The emitted code carrier, rather than the host's vocabulary, is pinned.
    const output = z.toJSONSchema(appMediaBrokerFailureSchema);
    for (const field of ["error", "stage", "reason"]) {
      expect(output.properties?.[field]).toEqual({
        type: "string",
        minLength: 1,
        maxLength: 256,
      });
    }
  },
);

it.each([
  ["input", { input: z.strictObject({ prompt: z.number() }) }],
  ["success output", { success: z.strictObject({ value: z.number() }) }],
  [
    "App-owned error",
    {
      ownError: z.strictObject({
        error: z.enum(["app_missing", "app_new_error"]),
      }),
    },
  ],
  ["effect and its derived approval", { effect: "external" as const }],
  ["requirement", { requires: ["app.storage"] as const }],
  ["Pending opt-in", { pending: true }],
] as const)("still pins a change to the App's %s", async (_name, change) => {
  const schema = appMediaBrokerFailureSchema;
  const before = await catalogMethods(declared(schema).methods);
  const after = await catalogMethods(declared(schema, change).methods);
  expect(after.methods.run?.digest).not.toBe(before.methods.run?.digest);
});

it("does not erase App-owned error choices that resemble platform codes", async () => {
  const schema = appMediaBrokerFailureSchema;
  const first = declared(schema, {
    ownError: z.strictObject({ error: z.enum(["timed_out", "capacity"]) }),
  });
  const changed = declared(schema, {
    ownError: z.strictObject({
      error: z.enum(["timed_out", "capacity", "read_only"]),
    }),
  });
  const before = await catalogMethods(first.methods);
  const after = await catalogMethods(changed.methods);
  expect(after.methods.run?.digest).not.toBe(before.methods.run?.digest);
});

it("keeps a pre-vocabulary Workflow compilable with its frozen refusal outlet", async () => {
  const before = await catalogMethods(
    declared(appMediaBrokerFailureSchema).methods,
  );
  const method = before.methods.run;
  if (method === undefined) throw new Error("The App did not emit run");
  const workflow: WorkflowDefinition = {
    format: "fungi.workflow/v1",
    title: "A saved Workflow",
    apps: { app: { appId: "app_contract" } },
    input: { type: "object", properties: {} },
    nodes: [
      {
        id: "call",
        kind: "app",
        app: "app",
        method: "run",
        methodDigest: method.digest,
        values: { prompt: { literal: "keep my mapping" } },
      },
    ],
    edges: [],
    output: { refused: { node: "call", port: "refused" } },
  };
  const bound = {
    app: { appId: "app_contract", installationId: "installation_contract" },
  };
  expect((await compile(workflow, { app_contract: before }, bound)).ok).toBe(
    true,
  );
  expect(
    accepts(parseProjection(method.output), {
      ...failure,
      reason: "future_platform_failure",
    }),
  ).toBe(true);
});

it("still pins a change to the refusal envelope's data contract", async () => {
  const schema = appMediaBrokerFailureSchema;
  const before = await catalogMethods(declared(schema).methods);
  const after = await catalogMethods(
    declared(schema.extend({ receipt: z.string() })).methods,
  );
  expect(after.methods.run?.digest).not.toBe(before.methods.run?.digest);
});
