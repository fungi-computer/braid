/** SQL owned here; execution order and conditions stay with the caller. */
export const graphRunStoreSchema = {
  createHubGraphRuns: `CREATE TABLE IF NOT EXISTS hub_graph_runs (run_id TEXT PRIMARY KEY,request_id TEXT NOT NULL UNIQUE,installation_id TEXT,workflow_id TEXT,actor_id TEXT NOT NULL,started_at INTEGER NOT NULL,record TEXT NOT NULL) STRICT`,
  createHubGraphRunsListing: `CREATE INDEX IF NOT EXISTS hub_graph_runs_listing ON hub_graph_runs(installation_id, actor_id, started_at DESC, run_id DESC)`,
  createHubGraphTerminalRuns: `CREATE TABLE IF NOT EXISTS hub_graph_terminal_runs (run_id TEXT PRIMARY KEY REFERENCES hub_graph_runs(run_id), outcome TEXT NOT NULL CHECK(outcome IN ('terminal','cancelled'))) STRICT`,
  createHubGraphNodeEvents: `CREATE TABLE IF NOT EXISTS hub_graph_node_events (run_id TEXT NOT NULL,graph_id TEXT NOT NULL,node_id TEXT NOT NULL,iteration TEXT NOT NULL,poll INTEGER NOT NULL,state TEXT NOT NULL,attempt INTEGER NOT NULL,record TEXT NOT NULL,PRIMARY KEY(run_id,graph_id,node_id,iteration,poll,state,attempt)) STRICT`,
  createWorkflowGraphReviews: `CREATE TABLE IF NOT EXISTS workflow_graph_reviews (run_id TEXT NOT NULL,node_id TEXT NOT NULL,iteration TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('pending','answered','delivered','timed_out','closed')),record TEXT NOT NULL,delivery TEXT,opened_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,PRIMARY KEY(run_id,node_id,iteration)) STRICT`,
};
