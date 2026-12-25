import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import type { Sandbox } from "@fungi.computer/mycelium/sandbox";
import {
  sandboxFailureLogFacts,
  type SandboxFailure,
} from "@fungi.computer/mycelium/sandbox-failure";
import { callCodeSandbox } from "./code-sandbox.js";
import { codeResult, type CodeResult } from "./code-result.js";
import type { CodeNode, Json } from "./schema.js";

/** Host-owned execution policy; no Workflow field can change this budget. */
export type CodeExecution = Readonly<{ sandbox: Sandbox; timeoutMs: number }>;
export type CodeFailure =
  | "invalid_source"
  | "guest_exception"
  | "deadline_exceeded"
  | "cancelled"
  | "sandbox_failed"
  | "invalid_output"
  | "result_limit";
/**
 * The Team's own `Error` text from a Code step that threw, shown back to that
 * Team only. It is the one open string a Code step's outcome carries; every
 * other refusal is the closed `code`.
 */
export const CODE_THROWN_MESSAGE_LIMIT = 300;
export type CodeRefusal = {
  kind: "refused";
  code: CodeFailure;
  message?: string;
};
export type CodeOutcome = CodeResult | Readonly<CodeRefusal>;
/**
 * What the Team's code threw, bounded and without control characters. A throw
 * that came from the platform (a capability or transport envelope) is not the
 * Team's text and is never repeated.
 */
const thrownMessage = (failure: SandboxFailure): string | undefined => {
  if (failure._tag !== "GuestThrew" || failure.transportMessage !== undefined)
    return undefined;
  if (failure.message.length === 0) return undefined;
  const text = (
    failure.name === "Error"
      ? failure.message
      : `${failure.name}: ${failure.message}`
  )
    .replace(/\p{Cc}|\p{Cf}/gu, " ")
    .trim();
  if (text.length === 0) return undefined;
  const points = Array.from(text);
  return points.length > CODE_THROWN_MESSAGE_LIMIT
    ? `${points.slice(0, CODE_THROWN_MESSAGE_LIMIT - 1).join("")}…`
    : text;
};
const emptyInput = S.Record(S.String, S.Never);
const jsonCopy = S.decodeUnknownSync(S.fromJsonString(S.MutableJson));
const failureCode = (failure: SandboxFailure): CodeFailure => {
  switch (failure._tag) {
    case "SourceInvalid":
      return "invalid_source";
    case "GuestThrew":
      return "guest_exception";
    case "DeadlineExceeded":
      return "deadline_exceeded";
    case "SandboxBusy":
      return "sandbox_failed";
    case "Cancelled":
      return "cancelled";
    case "ResultNotJson":
      return "invalid_output";
    case "ResultTooLarge":
      return "result_limit";
    case "DispatchLost":
    case "SandboxCrashed":
    case "BadResponse":
    case "CapabilityFailed":
    case "Unknown":
      return "sandbox_failed";
  }
};

/** Only mapped JSON crosses into Code; only a closed checkpoint crosses out. */
export function executeCode(
  host: CodeExecution,
  node: CodeNode,
  executionId: string,
  input: Json,
): Effect.Effect<CodeOutcome> {
  const serialized = JSON.stringify(input);
  return callCodeSandbox(host.sandbox, {
    executionId,
    code: node.source,
    timeoutMs: host.timeoutMs,
    bindings: {
      INPUT: {
        read: (request) => {
          S.decodeUnknownSync(emptyInput)(request, {
            onExcessProperty: "error",
          });
          return Promise.resolve(jsonCopy(serialized));
        },
      },
    },
  }).pipe(
    Effect.map((value) => codeResult(node.output, value)),
    Effect.catch((failure) => {
      const refused: CodeRefusal = {
        kind: "refused",
        code: failureCode(failure),
      };
      const message = thrownMessage(failure);
      if (message !== undefined) refused.message = message;
      if (refused.code !== "sandbox_failed")
        return Effect.succeed<CodeOutcome>(refused);
      // The Team gets the closed code only. This is the last place that holds
      // why the sandbox failed (a module that did not load, a lost dispatch, a
      // crash), so the host's log gets its class and place, never its text.
      return Effect.logError("code_sandbox_failed", {
        executionId,
        tag: failure._tag,
        ...sandboxFailureLogFacts(failure),
      }).pipe(Effect.as<CodeOutcome>(refused));
    }),
  );
}
