import { supabase, logEvent } from "../supabase.js";
import { invalidateTrendWeightCache } from "./trendScoring.js";
import { TOPIC_TRAITS } from "./strategyMemory.js";

const DIMENSIONS = ["source_platform", "title_pattern", "duration_bucket", "hook_style", "topic_trait"];

function weekStart(date = new Date()) {
  const value = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  value.setUTCDate(value.getUTCDate() - ((value.getUTCDay() + 6) % 7));
  return value.toISOString().slice(0, 10);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function durationBucket(seconds) {
  if (seconds <= 20) return "15-20s";
  if (seconds <= 60) return "21-60s";
  return "60s+";
}

/**
 * Multi-metric reward, normalized by log(views) so a 900-view outlier doesn't
 * dominate 100-view videos, and weighted toward the outcomes that actually
 * grow the channel: retention, likes/comments, and (heavily) subscribers and
 * shares. Mirrors the signals stored in quality_report by performanceTracker.
 */
export function performanceScore(job) {
  const views = Number(job.yt_views || 0);
  if (!views) return 0;
  const qr = job.quality_report || {};
  const likes = Number(job.yt_likes || 0);
  const comments = Number(job.yt_comments || 0);
  const subs = Number(qr.yt_subscribers_gained || 0);
  const shares = Number(qr.yt_shares || 0);
  const engRate = Math.min(0.5, (likes + comments * 2 + subs * 5 + shares * 3) / Math.max(views, 10));
  const retention = Number(job.yt_avg_view_percentage || 0) > 0 ? Math.min(1, Number(job.yt_avg_view_percentage) / 100) : 0.35;
  const ctr = Number(job.yt_ctr || 0) > 0 ? Math.min(0.5, Number(job.yt_ctr) / 100) : 0;
  return Math.log1p(views) * (0.5 + retention) * (1 + engRate * 8) * (1 + ctr * 2);
}

async function updatePosterior({ dimension, armKey, niche, success }) {
  const { data } = await supabase.from("bayesian_posteriors").select("*")
    .eq("dimension", dimension).eq("arm_key", armKey).eq("platform", "youtube").eq("niche", niche).maybeSingle();
  const alpha = Number(data?.alpha || 1) + (success ? 1 : 0);
  const beta = Number(data?.beta || 1) + (success ? 0 : 1);
  const samples = Number(data?.samples || 0) + 1;
  await supabase.from("bayesian_posteriors").upsert({
    dimension,
    arm_key: armKey,
    platform: "youtube",
    niche,
    alpha,
    beta,
    samples,
    posterior_mean: alpha / (alpha + beta),
    updated_at: new Date().toISOString(),
  }, { onConflict: "dimension,arm_key,platform,niche" });
}

export async function runWeeklyLearning(now = new Date()) {
  const runWeek = weekStart(now);
  // Runs daily (not once-per-week): each pass processes newly-matured outcomes
  // and updates the same weekly report row, so the learner starts adapting as
  // soon as the first videos have a week of stats instead of waiting.
  await supabase.from("learning_runs").upsert({ week_start: runWeek, status: "running", started_at: now.toISOString() }, { onConflict: "week_start" });

  try {
    // Shorts show their early distribution signal in ~24h; 48h delayed the
    // first adaptation loop too long. Videos still accumulating views can be
    // re-scored later only if we keep them out of `learning_outcomes`; the
    // multi-metric reward already discounts weak early numbers.
    const maturityCutoff = new Date(now.getTime() - 24 * 3600000).toISOString();
    const { data: jobs, error } = await supabase.from("pipeline_logs")
      .select("id,niche,title,source_platform,title_pattern,duration_seconds,yt_views,yt_likes,yt_comments,yt_ctr,yt_avg_view_percentage,quality_report,publish_schedule,preset_snapshot")
      .not("youtube_video_id", "is", null).lte("publish_schedule", maturityCutoff).not("yt_views", "is", null).limit(500);
    if (error) throw error;

    const unprocessed = [];
    for (const job of jobs || []) {
      const { data: seen } = await supabase.from("learning_outcomes").select("pipeline_log_id").eq("pipeline_log_id", job.id).maybeSingle();
      if (!seen) unprocessed.push(job);
    }
    const byNiche = Object.groupBy(unprocessed, (job) => job.niche || "unknown");
    const allByNiche = Object.groupBy(jobs || [], (job) => job.niche || "unknown");
    let observations = 0;
    const lowViewDiagnostics = [];
    for (const [niche, cohort] of Object.entries(byNiche)) {
      const historical = allByNiche[niche] || cohort;
      if (historical.length < 1) continue;
      const historicalScores = historical.map(performanceScore);
      const baseline = median(historicalScores);
      const medianViews = median(historical.map((j) => Number(j.yt_views || 0)));
      for (const job of cohort) {
        const score = performanceScore(job);
        const views = Number(job.yt_views || 0);
        // Low-view diagnostic: distinguish a distribution/impression problem
        // from a content problem so suppressed videos are visible in reports
        // instead of silently looking like bad ideas.
        if (views > 0 && (views < 25 || views < Math.max(10, medianViews * 0.2))) {
          lowViewDiagnostics.push({
            job_id: job.id,
            niche,
            title: String(job.title || "").slice(0, 90),
            views,
            median_views: medianViews,
            verdict: views <= 5 ? "likely platform-suppressed / packaging click-refusal — check Shorts feed distribution before changing the topic lane" : "weak packaging or topic pull — re-hook title/hook and test a different trait",
          });
        }
        const success = score >= baseline && score > 0 && views >= 5;
        const traits = Array.isArray(job.preset_snapshot?.topicTraits)
          ? job.preset_snapshot.topicTraits.filter((t) => TOPIC_TRAITS.includes(t)).slice(0, 2)
          : [];
        const arms = {
          source_platform: job.source_platform || "unknown",
          title_pattern: job.title_pattern || "unknown",
          duration_bucket: durationBucket(Number(job.duration_seconds || 0)),
          hook_style: job.preset_snapshot?.hookStyle || "unknown",
        };
        for (const dimension of ["source_platform", "title_pattern", "duration_bucket", "hook_style"]) {
          await updatePosterior({ dimension, armKey: arms[dimension], niche, success });
        }
        for (const trait of traits) {
          await updatePosterior({ dimension: "topic_trait", armKey: trait, niche, success });
        }
        await supabase.from("learning_outcomes").insert({
          pipeline_log_id: job.id,
          observed_at: now.toISOString(),
          cohort_key: `youtube:${niche}`,
          metric_value: score,
          cohort_median: baseline,
          success,
        });
        observations++;
      }
    }

    const { data: posteriors } = await supabase.from("bayesian_posteriors").select("*").gte("samples", 2).order("posterior_mean", { ascending: false }).limit(30);
    const recommendations = (posteriors || []).slice(0, 8).map((row) => `Prefer ${row.dimension}=${row.arm_key} for ${row.niche} (posterior ${(row.posterior_mean * 100).toFixed(0)}%, n=${row.samples}).`);
    if (!recommendations.length) recommendations.push("Collect at least two mature outcomes per strategy arm before changing production weights.");
    if (lowViewDiagnostics.length) {
      await logEvent("Learner", `Low-view diagnostic: ${lowViewDiagnostics.length} video(s) under 20% of niche median — ${lowViewDiagnostics.map((d) => `"${d.title}" (${d.views} views)`).join("; ")}`, { level: "warn" });
    }
    const report = {
      week_start: runWeek,
      observations,
      updated_trend_scoring_weights: posteriors || [],
      next_week_optimization_recommendations: recommendations,
      low_view_diagnostics: lowViewDiagnostics,
    };
    invalidateTrendWeightCache();
    await supabase.from("learning_runs").update({ status: "completed", completed_at: new Date().toISOString(), report }).eq("week_start", runWeek);
    await logEvent("Learner", `Weekly Bayesian update completed with ${observations} mature outcome(s)`);
    return report;
  } catch (error) {
    await supabase.from("learning_runs").update({ status: "failed", completed_at: new Date().toISOString(), error: error.message }).eq("week_start", runWeek);
    throw error;
  }
}
