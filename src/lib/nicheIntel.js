/**
 * NICHE INTELLIGENCE — "what is working right now" for this channel's niche.
 *
 * Pulls the top-performing recent YouTube Shorts for the niche's seed queries
 * (last 30 days, sorted by view count) via the authenticated YouTube Data API,
 * then distills them with one cheap LLM pass into a short creative brief:
 * winning hook archetypes, title structures, over-performing thematic lanes,
 * recurring tags, and angles to avoid.
 *
 * Cached in-process per niche (12h) so the harvester reranker + scriptwriter +
 * title selector share one API call per pipeline run. Failures are
 * best-effort: a missing digest never blocks content generation.
 */
import { youtubeClient } from "./youtubeClient.js";
import { llmJson } from "./llm.js";

const cache = new Map();
const TTL_MS = 12 * 60 * 60 * 1000;

function parseIsoDuration(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(iso || ""));
  if (!m) return 0;
  return (Number(m[1] || 0) * 86400) + (Number(m[2] || 0) * 3600) + (Number(m[3] || 0) * 60) + Number(m[4] || 0);
}

function extractHashtags(text) {
  return [...new Set((String(text || "").match(/#[\p{L}\p{N}_]{3,30}/gu) || []).map((h) => h.toLowerCase()))].slice(0, 8);
}

async function buildIntel(niche) {
  const preset = niche.editing_style_preset || {};
  const seeds = (
    Array.isArray(preset.intelSeeds) && preset.intelSeeds.length
      ? preset.intelSeeds
      : ["science explained", "how does it work", "why do we", "what if"]
  ).filter(Boolean).slice(0, 5);

  const yt = await youtubeClient(niche.target_channel || "primary");
  const publishedAfter = new Date(Date.now() - 30 * 86400000).toISOString();
  const idSet = new Set();
  for (const q of seeds) {
    try {
      const res = await yt.search.list({
        part: ["snippet"],
        q,
        type: "video",
        videoDuration: "short",
        order: "viewCount",
        publishedAfter,
        maxResults: 8,
        regionCode: niche.trend_region || "US",
        relevanceLanguage: niche.language === "hi" ? "hi" : "en",
        safeSearch: "moderate",
      });
      for (const item of res.data.items || []) {
        const id = item.id?.videoId;
        if (id) idSet.add(id);
      }
    } catch (err) {
      // Quota/API hiccup on one seed shouldn't kill the whole intel fetch.
      console.warn(`[nicheIntel] search "${q}" failed: ${err.message}`);
    }
  }
  if (!idSet.size) return null;

  const ids = [...idSet].slice(0, 24);
  const vres = await yt.videos.list({ part: ["snippet", "statistics", "contentDetails"], id: ids });
  const rows = (vres.data.items || [])
    .map((v) => ({
      id: v.id,
      title: v.snippet?.title || "",
      channel: v.snippet?.channelTitle || "",
      views: Number(v.statistics?.viewCount || 0),
      likes: Number(v.statistics?.likeCount || 0),
      comments: Number(v.statistics?.commentCount || 0),
      durationSec: parseIsoDuration(v.contentDetails?.duration),
      hashtags: extractHashtags(v.snippet?.description),
      description: (v.snippet?.description || "").slice(0, 220),
    }))
    .filter((v) => v.title && v.views > 20000 && v.durationSec > 8 && v.durationSec <= 180)
    .sort((a, b) => b.views - a.views)
    .slice(0, 14);
  if (!rows.length) return null;

  // Competitor-breakdown stats (outlier multiple vs this set's median, winning
  // duration): a video at 3x+ the median is a breakout, and the repeated shape
  // of breakouts is the lane to copy (never the topic itself).
  const sortedViews = rows.map((v) => v.views).sort((a, b) => a - b);
  const medianViews = sortedViews.length % 2 ? sortedViews[Math.floor(sortedViews.length / 2)] : Math.round((sortedViews[sortedViews.length / 2 - 1] + sortedViews[sortedViews.length / 2]) / 2);
  const sortedDur = rows.map((v) => v.durationSec).sort((a, b) => a - b);
  const medianDuration = sortedDur.length % 2 ? sortedDur[Math.floor(sortedDur.length / 2)] : Math.round((sortedDur[sortedDur.length / 2 - 1] + sortedDur[sortedDur.length / 2]) / 2);
  const outliers = rows.map((v) => ({ ...v, outlierMultiple: medianViews ? +(v.views / medianViews).toFixed(1) : 0 }));

  // Raw fallback digest if the LLM distillation fails
  const rawDigest = outliers.slice(0, 8).map((v) => `- "${v.title}" (${(v.views / 1000).toFixed(0)}K views, ${v.outlierMultiple}x set median${v.outlierMultiple >= 3 ? " OUTLIER" : ""}${v.hashtags.length ? `, tags ${v.hashtags.slice(0, 4).join(" ")}` : ""})`).join("\n");

  let digest = rawDigest;
  try {
    const res = await llmJson({
      tier: "fast",
      temperature: 0.2,
      maxTokens: 700,
      label: "nicheIntel",
      messages: [
        {
          role: "system",
          content: `You are a YouTube Shorts growth strategist analyzing real top-performing Shorts from the last 30 days for a faceless "explained" niche channel. From the supplied videos (title, views, likes, comments, hashtags) extract a compact creative brief for the writer/thumbnail/title team.
Return JSON only:
{"hook_archetypes":["3-5 winning first-3-second hook styles with a numeric proof point from the data"],
 "title_structures":["3-4 dominant title patterns with example titles (each under 60 chars)"],
 "thematic_lanes":["3-4 topic/angle lanes that are over-performing right now"],
 "gaps":["3 specific uncovered angles/questions viewers would click that these videos do NOT cover — must be original ideas, not repeats"],
 "hashtags":["#tag1","#tag2","#tag3","#tag4","#tag5"],
 "avoid":["2-3 overdone or weak angles"],
 "summary":"one sentence on what separates the winners"}
Rules: ground every point in the supplied data (treat videos marked outlier_multiple >= 3 as the strongest signal), keep each bullet under 120 chars, no generic advice like "be engaging".`,
        },
        {
          role: "user",
          content: JSON.stringify({ niche: niche.niche_name, median_views: medianViews, median_duration_sec: medianDuration, videos: outliers.map((v) => ({ title: v.title, views: v.views, outlier_multiple: v.outlierMultiple, likes: v.likes, comments: v.comments, durationSec: v.durationSec, hashtags: v.hashtags })) }),
        },
      ],
    });
    const parsed = JSON.parse(res.content || "{}");
    const fmt = (label, arr) => Array.isArray(arr) && arr.length ? `${label}: ${arr.join(" | ")}` : null;
    const lines = [
      parsed.summary ? `WHAT WINS RIGHT NOW: ${parsed.summary}` : null,
      fmt("WINNING HOOK ARCHETYPES", parsed.hook_archetypes),
      fmt("DOMINANT TITLE STRUCTURES", parsed.title_structures),
      fmt("OVER-PERFORMING LANES", parsed.thematic_lanes),
      fmt("GAPS / UNCOVERED ANGLES (original video ideas to mine)", parsed.gaps),
      `WINNING LENGTH: median ${medianDuration}s across last-30d top Shorts; set median ${(medianViews / 1000).toFixed(0)}K views, breakout = 3x+ median`,
      parsed.hashtags?.length ? `COMMON HASHTAGS: ${parsed.hashtags.join(" ")}` : null,
      fmt("AVOID", parsed.avoid),
      `TOP RECENT OUTLIERS (real last-30d Shorts):\n${rawDigest}`,
    ].filter(Boolean);
    if (lines.length) digest = lines.join("\n");
  } catch (err) {
    console.warn(`[nicheIntel] distillation failed (using raw outliers): ${err.message}`);
    digest = `TOP RECENT OUTLIERS IN THIS NICHE (last 30d, real YouTube views):\n${rawDigest}`;
  }

  return {
    digest,
    hashtags: [...new Set(rows.flatMap((r) => r.hashtags))].slice(0, 10),
    topTitles: rows.slice(0, 5).map((r) => ({ title: r.title, views: r.views })),
    fetchedAt: Date.now(),
  };
}

export async function getNicheIntel(niche) {
  if (!niche?.niche_name) return null;
  const key = niche.niche_name;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.fetchedAt < TTL_MS) return hit;
  if (hit?.pending) return hit.pending;
  const pending = buildIntel(niche)
    .then((result) => {
      if (result) cache.set(key, result);
      else cache.delete(key);
      return result;
    })
    .catch((err) => {
      console.warn(`[nicheIntel] unavailable: ${err.message}`);
      cache.delete(key);
      return null;
    });
  cache.set(key, { pending, fetchedAt: Date.now() });
  return pending;
}
