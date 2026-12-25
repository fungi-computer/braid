import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { expect, it } from "vitest";
import { createTriggerRunReservations } from "../src/runtime/trigger-run-reservations.js";

it("retains a webhook identity for an actual 24 hours across restart while preserving active-run accounting", () => {
  const database = new DatabaseSync(":memory:");
  const storage = fromNodeSqlite(database);
  let now = 86_399_000;
  const open = () =>
    createTriggerRunReservations({ ...storage, now: () => now });
  const scope = {
    installationId: "trellis",
    workflowId: "hook",
    commit: "a".repeat(40),
    triggerId: "hook",
  };
  const delivery = {
    host: "oyster",
    tenant: "owner",
    bindingId: "binding",
    eventId: "delivery",
  };
  const input = {
    scope,
    delivery,
    cargo: { n: 1 },
  };
  const owner = { host: delivery.host, tenant: delivery.tenant };
  try {
    const first = open().reserveWebhookDelivery(input);
    expect(open().bindTriggerRun(first.reservationId, "run-first")).toBe(
      "bound",
    );
    now += 86_400_000 - 1;
    expect(open().reserveWebhookDelivery(input)).toEqual({
      ...first,
      kind: "replay",
      runId: "run-first",
    });
    expect(open().pendingWebhookDeliveries(owner)[0]).toMatchObject({
      kind: "launch",
      reservationId: first.reservationId,
      runId: "run-first",
    });
    now++;
    const next = open().reserveWebhookDelivery(input);
    expect(next.kind).toBe("reserved");
    expect(next.reservationId).not.toBe(first.reservationId);
    expect(open().countActiveTriggerRuns(scope)).toBe(2);
    open().completeWebhookDelivery(first.reservationId, {
      eventId: "delivery",
      status: "started",
      reason: null,
    });
    expect(
      open()
        .pendingWebhookDeliveries(owner)
        .map((row) => row.reservationId),
    ).toEqual([next.reservationId]);
    expect(
      database
        .prepare(
          "SELECT delivery_record FROM hub_trigger_run_reservations WHERE reservation_id=?",
        )
        .get(first.reservationId),
    ).toMatchObject({ delivery_record: null });
  } finally {
    database.close();
  }
});

it("deduplicates, scopes identities, admits every new delivery, and expires unstarted cargo without a second store", () => {
  const database = new DatabaseSync(":memory:");
  const storage = fromNodeSqlite(database);
  let now = 1000;
  const open = () =>
    createTriggerRunReservations({ ...storage, now: () => now });
  const input = {
    scope: {
      installationId: "trellis",
      workflowId: "hook",
      commit: "a".repeat(40),
      triggerId: "hook",
    },
    delivery: {
      host: "oyster",
      tenant: "one",
      bindingId: "binding",
      eventId: "event",
    },
    cargo: { body: "retained verified intent" },
  };
  const owner = { host: "oyster", tenant: "one" };
  try {
    const first = open().reserveWebhookDelivery(input);
    expect(first.kind).toBe("reserved");
    expect(open().reserveWebhookDelivery(input)).toEqual({
      ...first,
      kind: "replay",
    });
    for (const delivery of [
      { ...input.delivery, host: "hub" },
      { ...input.delivery, tenant: "two" },
      { ...input.delivery, bindingId: "other" },
    ])
      expect(open().reserveWebhookDelivery({ ...input, delivery }).kind).toBe(
        "reserved",
      );
    expect(open().pendingWebhookDeliveries(owner)).toHaveLength(2);
    // Many at once from one sender: each waits its turn, none is refused.
    for (let event = 0; event < 60; event++)
      expect(
        open().reserveWebhookDelivery({
          ...input,
          delivery: { ...input.delivery, eventId: `burst-${String(event)}` },
        }).kind,
      ).toBe("reserved");
    expect(open().nextWebhookWake(owner)).toBe(now + 1000);
    now += 24 * 60 * 60 * 1000;
    expect(open().pendingWebhookDeliveries(owner)).toEqual([]);
    expect(open().nextWebhookWake(owner)).toBeNull();
    expect(open().countActiveTriggerRuns(input.scope)).toBe(0);
    expect(
      database
        .prepare("SELECT count(*) AS count FROM hub_trigger_run_reservations")
        .get(),
    ).toMatchObject({ count: 0 });
  } finally {
    database.close();
  }
});

it("retains a refusal receipt across restart, clears payload cargo, and never starts a replayed failed delivery", () => {
  const database = new DatabaseSync(":memory:");
  const storage = fromNodeSqlite(database);
  const open = () =>
    createTriggerRunReservations({ ...storage, now: () => 1000 });
  const owner = { host: "hub", tenant: "team" };
  const delivery = { ...owner, bindingId: "hook", eventId: "verified-digest" };
  const input = {
    scope: {
      installationId: "trellis",
      workflowId: "echo",
      commit: "a".repeat(40),
      triggerId: "hook",
    },
    delivery,
    cargo: { body: "private-payload-bytes" },
  };
  try {
    const first = open().reserveWebhookDelivery(input);
    expect(first.kind).toBe("reserved");
    open().completeWebhookDelivery(first.reservationId, {
      eventId: "sender-id",
      status: "refused",
      reason: "Trigger event does not match the run input",
    });
    expect(open().lastWebhookDelivery(owner, "hook")).toEqual({
      deliveryId: first.reservationId,
      eventId: "sender-id",
      bindingId: "hook",
      runId: null,
      receivedAt: 1000,
      status: "refused",
      reason: "Trigger event does not match the run input",
    });
    expect(
      open().lastWebhookDelivery({ ...owner, tenant: "other" }, "hook"),
    ).toBeNull();
    expect(open().pendingWebhookDeliveries(owner)).toEqual([]);
    expect(open().reserveWebhookDelivery(input)).toMatchObject({
      kind: "replay",
      reservationId: first.reservationId,
      runId: null,
    });
    const record = database
      .prepare(
        "SELECT delivery_record FROM hub_trigger_run_reservations WHERE reservation_id=?",
      )
      .get(first.reservationId);
    expect(JSON.stringify(record)).not.toContain("private-payload-bytes");
  } finally {
    database.close();
  }
});
