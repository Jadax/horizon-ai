/**
 * Daily autopilot runner (local Task Scheduler entry point).
 *
 * Cloud Run scheduling is unavailable on this project (billing disabled), so
 * this runs on the dev box every few hours via Windows Task Scheduler:
 *   - if today already has a completed/published job for an active niche, skip
 *   - if 3 attempts have already failed today, wait until tomorrow
 *   - otherwise run the full pipeline (which publishes public immediately)
 */
import "dotenv/config";
import { supabase, logEvent } from "../src/supabase.js";
import { runFullPipeline } from "../src/pipeline/run.js";

const now = new Date();
const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
const stamp = () => new Date().toISOString();
console.log(`[${stamp()}] daily-run check`);
try {
  const { data: niches } = await supabase.from("niche_configurations").select("niche_name").eq("active", true);
  const active = (niches || []).map((n) => n.niche_name).filter((n) => n !== "Leo");
  if (!active.length) { console.log("no active niches"); process.exit(0); }

  const { data: jobs, error } = await supabase
    .from("pipeline_logs")
    .select("id,niche,status,created_at")
    .in("niche", active)
    .gte("created_at", startOfDay)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);

  const succeeded = (jobs || []).some((j) => ["Published", "Scheduled", "Rendered", "Awaiting Approval"].includes(j.status));
  if (succeeded) { console.log(`[${stamp()}] today already has a successful job — skipping`); process.exit(0); }
  const attempts = (jobs || []).length;
  if (attempts >= 3) { console.log(`[${stamp()}] ${attempts} attempts today already — waiting for tomorrow`); process.exit(0); }

  console.log(`[${stamp()}] starting pipeline (attempt ${attempts + 1} today)`);
  const result = await runFullPipeline();
  console.log(`[${stamp()}] pipeline finished:`, JSON.stringify(result));
  process.exit(0);
} catch (err) {
  console.error(`[${stamp()}] daily-run failed:`, err.message);
  try { await logEvent("Scheduler", `daily-run wrapper failed: ${err.message}`, { level: "error" }); } catch {}
  process.exit(1);
}
