/** SQL owned here; execution order and conditions stay with the caller. */
export const runOwnerSchema = {
  createHubWorkflowRunCleanups: `CREATE TABLE IF NOT EXISTS hub_workflow_run_cleanups (
    run_id TEXT PRIMARY KEY REFERENCES hub_graph_runs(run_id), computer_id TEXT NOT NULL,
    acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1))
  ) STRICT`,
};
