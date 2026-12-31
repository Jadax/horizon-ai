/**
 * STRATEGY MEMORY — reads the Bayesian posteriors written by
 * closedLoopLearner and turns them into (a) prompt hints for the writer and
 * (b) lightweight rerank bonuses for topic traits, so every learned arm
 * actually changes production decisions instead of sitting in a report.
 */
import { supabase } from "../supabase.js";

// Transferable topic traits (learned dimension `topic_trait`). These describe
// the SHAPE of a topic (not its source/domain) so lessons survive new stories.
export const TOPIC_TRAITS = [
  "object_curiosity",   // a concrete thing/phenomenon with a surprising mechanism (peacock feather, EV truck, space object)
  "price_mechanic",     // why something costs what it does (taxes/tariffs, resale, shrinkflation, bills)
  "body_quirk",         // health/brain/body effect anchored in a visible subject
  "policy_explainer",   // government/regulation explained through everyday impact
  "macro_finance",      // markets, indices, asset returns, fund/personal-finance advice
  "work_career",        // office/productivity/career
  "celebrity_entertainment",
  "weather_disaster_news",
  "internet_trend",     // memes, viral protests, social-media storms, Gen-Z moments
  "cricket_sports",     // cricket, IPL, athletes, match drama
  "privacy_risk",       // tracking, data collection, phone settings, privacy leaks
  "scam_alert",         // fraud, phishing, OTP/UPI/bank scams, con tricks
  "security_breach",    // hacks, data leaks, account takeover, vulnerabilities
];

export const TOPIC_TRAIT_GUIDE = TOPIC_TRAITS.join(", ");

export async function getStrategyPosteriors(nicheName, { minSamples = 2, dims = ["title_pattern", "hook_style", "duration_bucket", "topic_trait"] } = {}) {
  if (!nicheName) return [];
  try {
    const { data, error } = await supabase
      .from("bayesian_posteriors")
      .select("dimension,arm_key,alpha,beta,samples,posterior_mean,updated_at")
      .eq("platform", "youtube")
      .eq("niche", nicheName)
      .in("dimension", dims)
      .gte("samples", Math.min(1, minSamples));
    if (error || !data) return [];
    return data.filter((r) => Number(r.samples) >= 1);
  } catch {
    return [];
  }
}

/** Map trait -> {mean, samples, confidence} for topic reranking. */
export async function getTopicTraitWeights(nicheName) {
  const rows = await getStrategyPosteriors(nicheName, { dims: ["topic_trait"] });
  const map = new Map();
  for (const r of rows) {
    const samples = Number(r.samples || 0);
    map.set(r.arm_key, {
      mean: Number(r.posterior_mean || 0.5),
      samples,
      confidence: Math.min(1, samples / 4),
    });
  }
  return map;
}

/** Bonus/penalty for a candidate's trait list; capped so it nudges, never hijacks. */
export function traitAdjustment(traits = [], weights = new Map()) {
  let adj = 0;
  for (const trait of traits) {
    const w = weights.get(trait);
    if (!w) continue;
    adj += (w.mean - 0.5) * 2 * w.confidence * 0.08;
  }
  return Math.max(-0.1, Math.min(0.1, adj));
}

function summarize(rows, dimension) {
  const arms = rows.filter((r) => r.dimension === dimension && Number(r.samples) >= 2 && r.arm_key !== "unknown");
  if (!arms.length) return null;
  const sorted = [...arms].sort((a, b) => Number(b.posterior_mean) - Number(a.posterior_mean));
  const best = sorted[0];
  const worst = sorted[sorted.length - 1];
  const fmt = (r) => `${r.arm_key} (${Math.round(Number(r.posterior_mean) * 100)}%, n=${r.samples})`;
  return { best, worst, sorted, text: sorted.length > 1 && Number(best.posterior_mean) - Number(worst.posterior_mean) >= 0.12 ? `best=${fmt(best)}, weakest=${fmt(worst)}` : `best=${fmt(best)}` };
}

/**
 * Prompt-ready learning summary. Deliberately hedged: with small n the
 * writer should treat these as tiebreakers, not hard rules.
 */
export async function getStrategyHints(nicheName) {
  const rows = await getStrategyPosteriors(nicheName, { minSamples: 2 });
  if (!rows.length) return null;
  const parts = [];
  const tp = summarize(rows, "title_pattern");
  if (tp) parts.push(`title_pattern: ${tp.text}`);
  const hs = summarize(rows, "hook_style");
  if (hs) {
    parts.push(`hook_style: ${hs.text}`);
    if (hs.sorted.length > 1) {
      parts.push(`For THIS script prefer hook_style="${hs.best.arm_key}" when it truthfully fits the topic; avoid repeating the weakest hook style unless the story demands it`);
    }
  }
  const dur = summarize(rows, "duration_bucket");
  if (dur) parts.push(`duration_bucket: ${dur.text}`);
  const tt = summarize(rows, "topic_trait");
  if (tt) {
    parts.push(`topic_trait: ${tt.text}`);
    if (tt.sorted.length > 1) parts.push(`Lean into the topic's ${tt.best.arm_key} angle (and avoid ${tt.worst.arm_key} framing) when truthful`);
  }
  if (!parts.length) return null;
  const totalSamples = Math.max(...rows.map((r) => Number(r.samples || 0)));
  return `LEARNED STRATEGY MEMORY (this niche's own Bayesian outcomes${totalSamples < 4 ? " — small sample, use as a tiebreaker only" : ""}): ${parts.join("; ")}.`;
}
