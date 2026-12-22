/**
 * Growth autopilot runner — shared by GitHub Actions (remote) and the local
 * Windows Task Scheduler task (fallback). Invoked several times a day; each
 * invocation:
 *   1. watchdog: flips stalled running jobs (>30 min) to Failed
 *   2. maintenance: stats refresh (views/retention), learning pass, engagement
 *   3. runs one pipeline job if today's successful count is below
 *      DAILY_VIDEO_TARGET (default 2/day) and no job is in flight / capped.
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
const TARGET_PER_DAY = Math.max(1, Math.min(4, parseInt(process.env.DAILY_VIDEO_TARGET || "2", 10) || 2));

async function runAux(label, fn) {
  try {
    const result = await fn();
    log(`${label}: ${typeof result === "string" ? result : JSON.stringify(result ?? { ok: true })}`);
  } catch (err) {
    console.error(`[${stamp()}] ${label} failed (non-fatal): ${err.message}`);
  }
}

async function main() {
  log(`automation run started (target ${TARGET_PER_DAY}/day)`);

  const { data: niches, error: nErr } = await supabase.from("niche_configurations").select("niche_name").eq("active", true);
  if (nErr) throw new Error(`Could not load niches: ${nErr.message}`);
  const active = (niches || []).map((n) => n.niche_name).filter((n) => n !== "Leo");

  // 1) Watchdog: a killed runner (CI timeout, machine sleep) used to leave a
  // row stuck in Synthesizing/Rendering forever. Mark it Failed so attempts
  // and dashboards stay truthful.
  if (active.length) {
    const staleCutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const { data: stale } = await supabase
      .from("pipeline_logs")
      .update({ status: "Failed", error: "Watchdog: run stalled/terminated before completion (auto-failed after 30 min)" })
      .in("niche", active)
      .in("status", [...RUNNING])
      .lt("created_at", staleCutoff)
      .select("id");
    if (stale?.length) log(`watchdog marked ${stale.length} stalled job(s) Failed`);
  }

  // 2) Always-on maintenance loops
  await runAux("stats refresh", () => refreshPublishedStats());
  await runAux("daily learning", () => runWeeklyLearning());
  await runAux("engagement pass", () => runEngagementPass());

  if (!active.length) { log("no active niches — done"); return; }

  const now = new Date();
  const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const { data: jobs, error } = await supabase
    .from("pipeline_logs")
    .select("id,niche,status,created_at")
    .in("niche", active)
    .gte("created_at", startOfDay)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);

  const inFlightCutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const inFlight = (jobs || []).find((j) => RUNNING.has(j.status) && j.created_at >= inFlightCutoff);
  if (inFlight) { log(`job ${inFlight.id.slice(0, 8)} is still ${inFlight.status} — skipping pipeline`); return; }

  const successCount = (jobs || []).filter((j) => SUCCESS.has(j.status)).length;
  if (successCount >= TARGET_PER_DAY) { log(`today already has ${successCount}/${TARGET_PER_DAY} successful jobs — skipping pipeline`); return; }

  const attempts = (jobs || []).length;
  if (attempts >= TARGET_PER_DAY + 2) { log(`${attempts} attempts today already — waiting for tomorrow`); return; }

  log(`starting pipeline (success ${successCount}/${TARGET_PER_DAY}, attempt ${attempts + 1} today)`);
  const result = await runFullPipeline();
  log(`pipeline finished: ${JSON.stringify(result)}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`[${stamp()}] automation run failed:`, err.message);
    process.exit(1);
  });
