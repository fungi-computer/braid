import * as S from "effect/Schema";
import * as Option from "effect/Option";
import type { RepositoryRef } from "@fungi.computer/agar/git";
import type { HostActor } from "@fungi.computer/puffball/app-method-runtime";
import {
  appBackendBindingOperation,
  scopeOperationToMethod,
  appBackendBindingsSchema,
  appCapabilityIdSchema,
} from "@fungi.computer/puffball/app";
import type { Issue, Node } from "../index.js";
import { gitAccessScope, resolveGitAccess } from "../git-access.js";
import {
  resolveWorkflowNodeTarget,
  workflowNodeWithinCeiling,
  type WorkflowNodeTarget,
  type WorkflowNodeCeiling,
} from "./graph-dispatch.js";
import { runCeilingSchema, type RunCeiling } from "./run-ceiling.js";
import type {
  WorkflowRunAuthorityPorts,
  WorkflowRunMember,
} from "./run-authority.js";

/** Same Computer-bound requirements as live Workflow App admission. */
export function workflowMethodRequiresComputer(
  requires: RunCeiling["nodes"][number]["capabilities"],
): boolean {
  return requires.some(
    (capability) =>
      capability === "computer.list" ||
      capability === "computer.readFile" ||
      capability === "computer.writeFile" ||
      capability === "computer.execute" ||
      capability === "media.generation",
  );
}

const gitRefusalReason = S.Literals([
  "permission_off",
  "release_cannot",
  "repository_missing",
  "app_unavailable",
  "owner_required",
  "no_access",
  "unattended_start",
]);
/** Why a host refused one repository: a closed set, never free text. */
export type WorkflowGitRefusalReason = typeof gitRefusalReason.Type;
const gitRefusalCause = S.decodeUnknownOption(
  S.Struct({ reason: gitRefusalReason }),
);
/** The reason a host's typed refusal carries; an unnamed refusal has no access. */
export function workflowGitRefusalReason(
  cause: unknown,
): WorkflowGitRefusalReason {
  const named = gitRefusalCause(cause);
  return Option.isSome(named) ? named.value.reason : "no_access";
}

/** The one step and repository a start was refused for. */
export type WorkflowGitRefusal = Readonly<{
  nodeId: string;
  graphId?: string;
  /** The step as its author named it, else its id. */
  step: string;
  repository: RepositoryRef;
  scope: "read" | "write";
  reason: WorkflowGitRefusalReason;
}>;

/**
 * The refusal in plain words: the step, the repository, what was refused and
 * where a person reviews it. Every host and trigger says it the same way.
 */
export function workflowGitRefusalIssue(
  refusal: WorkflowGitRefusal,
  apps: readonly Readonly<{ installationId: string; displayName: string }>[],
): Issue {
  const { repository, scope } = refusal;
  const installationId =
    repository.kind === "installation" ? repository.installationId : null;
  const app =
    installationId === null
      ? "the Team's source repositories"
      : (apps.find((entry) => entry.installationId === installationId)
          ?.displayName ?? "its App");
  const review = `Review it in Settings, App permissions, ${app}.`;
  const why = {
    unattended_start:
      "only a run you start, or a trigger you turn on, can push as you.",
    permission_off: `${app} doesn't have "Use Git repositories". ${review}`,
    release_cannot: `this release of ${app} offers Workflows no Git ${scope}. Update ${app}, then run it again.`,
    repository_missing:
      installationId === null
        ? "the Team has no source repository with that name."
        : `${app} has no repository with that name. Check the name in ${app}.`,
    app_unavailable: `${app} isn't available to you right now. ${review}`,
    owner_required:
      "only the Team's owner and admins can. Ask one of them to run it.",
    no_access: `you don't have Git ${scope} access to it${installationId === null ? "" : ` in ${app}`}. Ask the Team's owner or an admin to check your role in Settings, Team, Members.`,
  } satisfies Record<WorkflowGitRefusalReason, string>;
  const action = scope === "read" ? "can't read" : "can't push to";
  const issue = {
    code: "binding" as const,
    node: refusal.nodeId,
    message: `"${refusal.step}" ${action} ${repository.repository}: ${why[refusal.reason]}`,
  };
  return refusal.graphId === undefined
    ? issue
    : { ...issue, graph: refusal.graphId };
}

/**
 * A push to an installed App's repository acts as the member, so a run a step
 * started and a trigger an Agent armed hold none. Agents push only to their
 * own fork.
 */
export function unattendedPushRefusal(
  ceiling: Pick<RunCeiling, "nodeGitAccess">,
  apps: Parameters<typeof workflowGitRefusalIssue>[1],
): Issue | null {
  const write = ceiling.nodeGitAccess.find(
    ({ gitAccess }) =>
      gitAccess.repository.kind === "installation" && "branches" in gitAccess,
  );
  if (write === undefined) return null;
  const refusal: WorkflowGitRefusal = {
    nodeId: write.nodeId,
    step: write.nodeId,
    repository: write.gitAccess.repository,
    scope: "write",
    reason: "unattended_start",
  };
  return workflowGitRefusalIssue(
    write.graphId === undefined
      ? refusal
      : { ...refusal, graphId: write.graphId },
    apps,
  );
}

/** Hosts provide their existing live human admission, never the compiled catalog as a grant. */
export type WorkflowCeilingCapturePorts = Readonly<{
  node(
    actor: Extract<HostActor, { kind: "member" }>,
    member: WorkflowRunMember,
    target: WorkflowNodeTarget,
  ): Promise<WorkflowNodeCeiling | null>;
  git(
    actor: Extract<HostActor, { kind: "member" }>,
    member: WorkflowRunMember,
    repository: RepositoryRef,
    scope: "read" | "write",
    /** `false` refuses without naming why. */
  ): Promise<boolean | WorkflowGitRefusalReason>;
}>;

/** Assemble the start ceiling from real host admissions; minting and invocation stay outside capture. */
export function createWorkflowCeilingCapture(
  ports: WorkflowCeilingCapturePorts,
): WorkflowRunAuthorityPorts["capture"] {
  return async (preparation, actor, member) => {
    const initiator = preparation.initiatedBy;
    const human =
      initiator.kind === "member"
        ? initiator.memberId
        : initiator.grantorMemberId;
    if (actor.memberId !== human) return null;
    const nodes: RunCeiling["nodes"][number][] = [];
    const nodeGitAccess: RunCeiling["nodeGitAccess"][number][] = [];
    let refusedGit: WorkflowGitRefusal | undefined;
    const captureGraph = async (
      graphId: string | undefined,
      graphNodes: readonly Node[],
    ): Promise<boolean> => {
      for (const node of graphNodes) {
        if (node.kind !== "app") continue;
        const binding = preparation.plan.bindings[node.app];
        if (binding === undefined || !("installationId" in binding))
          return false;
        const coordinates =
          graphId === undefined
            ? { nodeId: node.id }
            : { nodeId: node.id, graphId };
        const resolved = resolveWorkflowNodeTarget(preparation, {
          ...coordinates,
          installationId: binding.installationId,
          method: node.method,
        });
        if (resolved === null) return false;
        const requires = S.decodeUnknownOption(S.Array(appCapabilityIdSchema))(
          resolved.method.requires,
        );
        if (Option.isNone(requires)) return false;
        if (
          preparation.computerId === null &&
          (workflowMethodRequiresComputer(requires.value) ||
            node.gitAccess !== undefined)
        )
          return false;
        const scopedMethod = {
          effect: resolved.method.effect,
          requires: requires.value,
        };
        const admitted = await ports.node(actor, member, resolved.target);
        if (
          admitted === null ||
          !workflowNodeWithinCeiling(resolved.method, admitted)
        )
          return false;
        const level =
          resolved.method.effect === "read" ? "read" : admitted.level;
        const bindings = S.decodeUnknownSync(appBackendBindingsSchema)(
          admitted.bindings
            .map((binding) => ({
              name: binding.name,
              operations: binding.operations.filter((name) => {
                const operation = appBackendBindingOperation(
                  binding.name,
                  name,
                );
                return (
                  operation !== undefined &&
                  scopeOperationToMethod(operation, scopedMethod, level)
                );
              }),
            }))
            .filter((binding) => binding.operations.length > 0),
        );
        nodes.push({
          ...coordinates,
          level,
          capabilities: admitted.capabilities.filter((capability) =>
            resolved.method.requires.includes(capability),
          ),
          bindings,
        });
        if (node.gitAccess !== undefined) {
          const gitAccess = resolveGitAccess(
            preparation.plan.bindings,
            node.gitAccess,
            "triggerRepository" in preparation
              ? preparation.triggerRepository
              : undefined,
          );
          // Read access never needs more than read, whatever the node's level.
          const scope =
            gitAccess === null || gitAccessScope(gitAccess) === "read"
              ? "read"
              : level;
          if (gitAccess === null) return false;
          const granted = await ports.git(
            actor,
            member,
            gitAccess.repository,
            scope,
          );
          if (granted !== true) {
            const refusal = {
              ...coordinates,
              step: node.title ?? node.id,
              repository: gitAccess.repository,
              scope,
              reason: granted === false ? ("no_access" as const) : granted,
            };
            refusedGit = refusal;
            return false;
          }
          nodeGitAccess.push({ ...coordinates, gitAccess });
        }
      }
      return true;
    };
    const captureAll = async (): Promise<boolean> => {
      if (!(await captureGraph(undefined, preparation.plan.definition.nodes)))
        return false;
      for (const [graphId, graph] of Object.entries(
        preparation.plan.definition.subgraphs ?? {},
      ))
        if (!(await captureGraph(graphId, graph.nodes))) return false;
      return true;
    };
    if (!(await captureAll()))
      return refusedGit === undefined ? null : { refusedGit };
    const decoded = S.decodeUnknownOption(runCeilingSchema)(
      { nodes, nodeGitAccess },
      { onExcessProperty: "error" },
    );
    return Option.isSome(decoded) ? decoded.value : null;
  };
}
