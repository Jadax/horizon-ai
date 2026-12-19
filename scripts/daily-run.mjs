/**
 * Daily autopilot runner — shared by GitHub Actions (remote, primary) and the
 * local Windows Task Scheduler task (fallback when the dev box is on).
 *
 * Every invocation:
 *   1. refreshes published stats (views/likes/comments + retention/CTR)
 *   2. runs the daily Bayesian learning pass
 *   3. runs the Agent 7 comment engagement pass
 *   4. runs the full pipeline at most once per UTC day for active niches,
 *      skipping if a job is already running, already succeeded today, or
 *      3 attempts have failed today (DB-backed guard works across machines).
 */
import "dotenv/config";
import { supabase } from "../src/supabase.js";
import { runFullPipeline } from "../src/pipeline/run.js";
import { refreshPublishedStats } from "../src/lib/performanceTracker.js";
import { runWeeklyLearning } from "../src/lib/closedLoopLearner.js";
import { runEngagementPass } from "../src/pipeline/agent7_engage.js";

const stamp = () => new Date().toISOString();
const log = (msg) => console.log(`[${stamp()}] ${msg}`);

const RUNNING = new Set(["Queued", "Sourcing", "Scripting", "Synthesizing", "Rendering", "Uploading"]);
const SUCCESS = new Set(["Published", "Scheduled", "Rendered", "Awaiting Approval"]);

async function runAux(label, fn) {
  try {
    const result = await fn();
    log(`${label}: ${typeof result === "string" ? result : JSON.stringify(result ?? { ok: true })}`);
  } catch (err) {
    console.error(`[${stamp()}] ${label} failed (non-fatal): ${err.message}`);
  }
}

async function main() {
  log("automation run started");

  // Always-on maintenance loops (previously only ran inside the long-lived
  // server process, which is dead on Cloud Run and absent in CI).
  await runAux("stats refresh", () => refreshPublishedStats());
  await runAux("daily learning", () => runWeeklyLearning());
  await runAux("engagement pass", () => runEngagementPass());

  const now = new Date();
  const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const { data: niches, error: nErr } = await supabase.from("niche_configurations").select("niche_name").eq("active", true);
  if (nErr) throw new Error(`Could not load niches: ${nErr.message}`);
  const active = (niches || []).map((n) => n.niche_name).filter((n) => n !== "Leo");
  if (!active.length) { log("no active niches — done"); return; }

  const { data: jobs, error } = await supabase
    .from("pipeline_logs")
    .select("id,niche,status,created_at")
    .in("niche", active)
    .gte("created_at", startOfDay)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);

  const inFlightCutoff = new Date(Date.now() - 45 * 60 * 1000).toISOString();
  const inFlight = (jobs || []).find((j) => RUNNING.has(j.status) && j.created_at >= inFlightCutoff);
  if (inFlight) { log(`job ${inFlight.id.slice(0, 8)} is still ${inFlight.status} — skipping pipeline`); return; }

  const succeeded = (jobs || []).some((j) => SUCCESS.has(j.status));
  if (succeeded) { log("today already has a successful job — skipping pipeline"); return; }

  const attempts = (jobs || []).length;
  if (attempts >= 3) { log(`${attempts} attempts today already — waiting for tomorrow`); return; }

  log(`starting pipeline (attempt ${attempts + 1} today)`);
  const result = await runFullPipeline();
  log(`pipeline finished: ${JSON.stringify(result)}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`[${stamp()}] automation run failed:`, err.message);
    process.exit(1);
  });
