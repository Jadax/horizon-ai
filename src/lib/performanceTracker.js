/**
 * PERFORMANCE TRACKER — now also tracks revenue
 */
import { supabase, logEvent } from "../supabase.js";
import { youtubeClient, youtubeAnalyticsClient } from "./youtubeClient.js";
import { trackRevenue, estimateRevenue } from "./monetization.js";

/** Per-video retention + CTR from YouTube Analytics (last 90 days). Returns
 * Map(videoId → { avgViewPct, ctr, subsGained }) — best-effort: missing scope
 * or API hiccup returns an empty map so raw stats still refresh. */
async function fetchAnalyticsMetrics(channelKey, videoIds) {
  const out = new Map();
  if (!videoIds.length) return out;
  try {
    const ytAnalytics = await youtubeAnalyticsClient(channelKey);
    const endDate = new Date().toISOString().slice(0, 10);
    const startDate = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
    const base = {
      ids: "channel==MINE",
      startDate,
      endDate,
      // Per-video report needs plural `dimensions=video` AND sort/maxResults
      // (singular `dimension` silently returns aggregate-only rows with no
      // video column, which made every per-video lookup come back empty).
      dimensions: "video",
      sort: "-views",
      maxResults: 200,
    };
    let rows = [];
    let headers = [];
    try {
      const resp = await ytAnalytics.reports.query({
        ...base,
        metrics: "views,averageViewDuration,averageViewPercentage,likes,comments,subscribersGained,shares",
      });
      headers = (resp.data.columnHeaders || []).map((h) => h.name);
      rows = resp.data.rows || [];
    } catch (err) {
      await logEvent("Performance Tracker", `Analytics video query failed: ${String(err.message || err).slice(0, 120)}`, { level: "warn" });
    }
    const idx = (name) => headers.indexOf(name);
    const iVideo = idx("video");
    const iPct = idx("averageViewPercentage");
    const iCtr = idx("impressionClickThroughRate");
    const iSubs = idx("subscribersGained");
    const iShares = idx("shares");
    for (const row of rows) {
      const id = row[iVideo];
      if (!id) continue;
      out.set(id, {
        avgViewPct: iPct >= 0 ? Number(row[iPct]) : null,
        ctr: iCtr >= 0 ? Number(row[iCtr]) : null,
        subsGained: iSubs >= 0 ? Number(row[iSubs]) : null,
        shares: iShares >= 0 ? Number(row[iShares]) : null,
      });
    }
    if (!out.size) await logEvent("Performance Tracker", `Analytics returned no rows for channel "${channelKey}"`, { level: "warn" });
  } catch (err) {
    await logEvent("Performance Tracker", `Analytics retention/CTR fetch skipped for "${channelKey}": ${String(err.message || err).slice(0, 140)}`, { level: "warn" });
  }
  return out;
}

export async function refreshPublishedStats(minAgeHours = 6, refreshIntervalHours = 6) {
  const cutoff = new Date(Date.now() - minAgeHours * 60 * 60 * 1000).toISOString();
  const staleCutoff = new Date(Date.now() - refreshIntervalHours * 60 * 60 * 1000).toISOString();

  const { data: jobs, error } = await supabase
    .from("pipeline_logs")
    .select("id, niche, youtube_video_id, target_channel, stats_updated_at, title, description, affiliate_products, affiliate_revenue, quality_report")
    .not("youtube_video_id", "is", null)
    .lte("publish_schedule", cutoff)
    .or(`stats_updated_at.is.null,stats_updated_at.lte.${staleCutoff}`)
    .limit(50);

  if (error || !jobs?.length) return;

  const byChannel = {};
  for (const j of jobs) {
    const key = j.target_channel || "primary";
    (byChannel[key] = byChannel[key] || []).push(j);
  }

  for (const [channelKey, channelJobs] of Object.entries(byChannel)) {
    try {
      const yt = await youtubeClient(channelKey);
      const ids = channelJobs.map((j) => j.youtube_video_id);
      const analytics = await fetchAnalyticsMetrics(channelKey, ids);
      const { data } = await yt.videos.list({ part: ["statistics"], id: ids });
      const statsById = Object.fromEntries((data.items || []).map((v) => [v.id, v.statistics]));

      for (const j of channelJobs) {
        const stats = statsById[j.youtube_video_id];
        const a = analytics.get(j.youtube_video_id);
        if (!stats && !a) continue;
        
        const views = parseInt(stats?.viewCount || "0", 10);
        const likes = parseInt(stats?.likeCount || "0", 10);
        const comments = parseInt(stats?.commentCount || "0", 10);
        // Extra growth signals that have no dedicated column live in the
        // existing quality_report jsonb (subscriber conversion + shares are
        // the two metrics the income/growth loop optimises next).
        const prevQr = j.quality_report && typeof j.quality_report === "object" ? j.quality_report : {};
        const extraQr = {};
        if (Number.isFinite(a?.avgViewPct)) extraQr.yt_avg_view_percentage = Number(a.avgViewPct.toFixed(1));
        if (Number.isFinite(a?.subsGained)) extraQr.yt_subscribers_gained = Number(a.subsGained);
        if (Number.isFinite(a?.shares)) extraQr.yt_shares = Number(a.shares);
        const statsPatch = {
          ...(stats ? { yt_views: views, yt_likes: likes, yt_comments: comments } : {}),
          ...(Number.isFinite(a?.avgViewPct) ? { yt_avg_view_percentage: Number(a.avgViewPct.toFixed(1)) } : {}),
          ...(Number.isFinite(a?.ctr) && a.ctr > 0 ? { yt_ctr: Number(a.ctr.toFixed(2)) } : {}),
          ...(Object.keys(extraQr).length ? { quality_report: { ...prevQr, ...extraQr } } : {}),
          stats_updated_at: new Date().toISOString(),
        };
        
        await supabase
          .from("pipeline_logs")
          .update(statsPatch)
          .eq("id", j.id);

        // ─── TRACK REVENUE WITH REAL VIEW DATA ────────────────────
        const revenue = estimateRevenue(views, 'youtube', j.niche || 'default');
        // Only track if revenue > 0 and we have views
        if (views > 0 && revenue > 0) {
          await trackRevenue(j.id, 'youtube', revenue, views);
          
          // Estimated platform revenue is not affiliate revenue or payout data.
          await supabase
            .from("pipeline_logs")
            .update({ estimated_platform_revenue: revenue })
            .eq("id", j.id);
        }
      }
      await logEvent("Performance Tracker", `Refreshed stats for ${channelJobs.length} video(s) on channel "${channelKey}"`);
    } catch (err) {
      await logEvent("Performance Tracker", `Stats refresh failed for channel "${channelKey}": ${err.message}`, { level: "warn" });
    }
  }
}

// ─── POSTING-TIME OPTIMIZER ────────────────────────────────────────────
// Learns the niche's best publish UTC hour from real view data: every 6h the
// performance tracker refreshes yt_views on pipeline_logs, and each published
// job carries its publish_schedule, so we bucket jobs by UTC hour and return
// the hour with the highest average views. Falls back to the region-rotation
// defaults (agent5 nextPublishSlot) until the niche has enough samples.
const hourCache = new Map();
const HOUR_CACHE_TTL = 6 * 60 * 60 * 1000;

export async function learnedUploadHour(nicheName, { minSamples = 3 } = {}) {
  if (!nicheName) return null;
  const cached = hourCache.get(nicheName);
  if (cached && Date.now() - cached.at < HOUR_CACHE_TTL) return cached.hour;

  const { data, error } = await supabase
    .from("pipeline_logs")
    .select("publish_schedule, yt_views")
    .eq("niche", nicheName)
    .not("youtube_video_id", "is", null)
    .not("yt_views", "is", null)
    .not("publish_schedule", "is", null)
    .order("publish_schedule", { ascending: false })
    .limit(60);

  if (error || !data?.length || data.length < minSamples) return null;

  const byHour = new Map();
  for (const job of data) {
    const dt = new Date(job.publish_schedule);
    // Integer-hour buckets: fractional buckets (14.0 vs 14.5) fragmented
    // small samples below minSamples and starved the learner.
    const hour = Math.floor(dt.getTime() / 3600000) % 24;
    const views = Number(job.yt_views) || 0;
    const entry = byHour.get(hour) || { sum: 0, n: 0 };
    entry.sum += views;
    entry.n += 1;
    byHour.set(hour, entry);
  }

  let bestHour = null;
  let bestAvg = -1;
  for (const [hour, entry] of byHour) {
    const avg = entry.sum / entry.n;
    if (avg > bestAvg) {
      bestAvg = avg;
      bestHour = hour;
    }
  }
  hourCache.set(nicheName, { hour: bestHour, at: Date.now() });
  return bestHour;
}
