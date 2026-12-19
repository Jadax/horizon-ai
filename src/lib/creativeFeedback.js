/**
 * CREATIVE FEEDBACK — turns real YouTube performance + viewer comments into
 * prompt context for the writer. This is the fast half of the self-improving
 * loop: every new video learns from the channel's own best/worst performing
 * hooks, titles, retention and from what viewers actually argued about.
 */
import { supabase } from "../supabase.js";

function fmtMetrics(w) {
  const bits = [`${Number(w.yt_views || 0).toLocaleString()} views`];
  if (Number(w.yt_likes || 0)) bits.push(`${Number(w.yt_likes)} likes`);
  if (Number(w.yt_comments || 0)) bits.push(`${Number(w.yt_comments)} comments`);
  if (Number(w.yt_avg_view_percentage) > 0) bits.push(`${Number(w.yt_avg_view_percentage).toFixed(0)}% avg viewed`);
  if (Number(w.yt_ctr) > 0) bits.push(`${Number(w.yt_ctr).toFixed(1)}% CTR`);
  return bits.join(", ");
}

/**
 * Anti-template variation brief. YouTube's 2025 "inauthentic content" policy
 * penalises interchangeable template output, so each new video should differ
 * from the recent run on multiple creative axes while keeping the channel's
 * recognisable brand look/voice.
 */
export async function getVariationBrief(nicheName) {
  if (!nicheName) return null;
  try {
    const { data } = await supabase
      .from("pipeline_logs")
      .select("title_pattern, preset_snapshot, format_decision, duration_seconds, created_at")
      .eq("niche", nicheName)
      .not("rendered_video_url", "is", null)
      .order("created_at", { ascending: false })
      .limit(6);
    const recent = (data || []).filter((r) => r.preset_snapshot || r.title_pattern);
    if (!recent.length) return "Recent channel history: none yet — establish the baseline format.";
    const summarize = (r) => {
      const p = r.preset_snapshot || {};
      const f = r.format_decision || {};
      return {
        hook: p.hookStyle || "?",
        title: r.title_pattern || f.title_pattern || "?",
        music: p.music_energy || f.music_energy || "?",
        dur: Math.round(Number(r.duration_seconds) || 0),
      };
    };
    const last = recent.map(summarize);
    const lastOne = last[0];
    const lastHook = new Set(last.slice(0, 2).map((x) => x.hook).filter((x) => x !== "?"));
    const lastTitle = new Set(last.slice(0, 2).map((x) => x.title).filter((x) => x !== "?"));
    return `VARIATION BRIEF (avoid template repetition — YouTube's 2025 inauthentic-content policy):
Last ${last.length} videos — ${last.map((x, i) => `#${i + 1}: hook=${x.hook}, title=${x.title}, music=${x.music}, ${x.dur}s`).join(" | ")}.
For THIS video: do NOT reuse the immediately previous hook_style (${lastOne.hook}) or title_pattern (${lastOne.title}) unless no alternative truthfully fits; prefer a fresh hook archetype and title pattern that genuinely match this topic. Keep the channel's signature voice, fonts, caption look and 30-45s length consistent.`.replace(/\n/g, " ");
  } catch {
    return null;
  }
}

export async function getCreativeFeedback(nicheName) {
  if (!nicheName) return null;
  try {
    const { data: all } = await supabase
      .from("pipeline_logs")
      .select("id,title,script,yt_views,yt_likes,yt_comments,yt_avg_view_percentage,yt_ctr,title_pattern,preset_snapshot,duration_seconds,created_at")
      .eq("niche", nicheName)
      .not("youtube_video_id", "is", null)
      .not("yt_views", "is", null)
      .order("yt_views", { ascending: false })
      .limit(60);
    const rows = (all || []).filter((r) => r.title && r.script);
    if (!rows.length) return null;

    const lines = [];
    const winners = rows.slice(0, 5);
    lines.push("PROVEN WINNERS ON THIS CHANNEL (real YouTube data — copy their hook shape, specificity, pacing and title angle; NEVER copy their topics):");
    for (const w of winners) {
      const hook = String(w.script || "").split(/(?<=[.!?])\s+/).slice(0, 2).join(" ").slice(0, 240);
      const style = w.preset_snapshot?.hookStyle ? `, hook=${w.preset_snapshot.hookStyle}` : "";
      lines.push(`- "${w.title}" (${fmtMetrics(w)}${w.title_pattern ? `, pattern=${w.title_pattern}` : ""}${style}, ${Math.round(Number(w.duration_seconds) || 0)}s) — opening: "${hook}"`);
    }

    // Under-performers: only meaningful once the channel has a few published
    // videos; show them as things to avoid repeating.
    if (rows.length >= 4) {
      const sorted = [...rows].sort((a, b) => Number(a.yt_views || 0) - Number(b.yt_views || 0));
      const losers = sorted.slice(0, Math.min(2, Math.floor(rows.length / 3))).filter((l) => !winners.includes(l));
      if (losers.length) {
        lines.push("UNDERPERFORMERS — learn what NOT to repeat (angle/title/structure):");
        for (const l of losers) {
          const opener = String(l.script || "").split(/(?<=[.!?])\s+/).slice(0, 1).join(" ").slice(0, 150);
          lines.push(`- "${l.title}" (${fmtMetrics(l)}${l.title_pattern ? `, pattern=${l.title_pattern}` : ""}) — opening: "${opener}"`);
        }
      }
    }

    // Hook archetype winners (stored on preset_snapshot.hookStyle)
    const byStyle = new Map();
    for (const r of rows) {
      const style = r.preset_snapshot?.hookStyle;
      if (!style) continue;
      const e = byStyle.get(style) || { views: 0, n: 0 };
      e.views += Number(r.yt_views || 0); e.n++;
      byStyle.set(style, e);
    }
    if (byStyle.size) {
      const ranked = [...byStyle.entries()].map(([style, e]) => ({ style, avg: e.views / e.n, n: e.n })).sort((a, b) => b.avg - a.avg);
      if (ranked[0].avg > 0) {
        lines.push(`HOOK ARCHETYPE DATA: best so far = ${ranked[0].style} (avg ${Math.round(ranked[0].avg).toLocaleString()} views, n=${ranked[0].n}); prefer it when truthful to the script, and try a different archetype when it would fit naturally.`);
      }
    }

    let comments = [];
    try {
      const { data } = await supabase
        .from("engagement")
        .select("comment_text,classification")
        .eq("niche", nicheName)
        .in("classification", ["critique", "question"])
        .order("created_at", { ascending: false })
        .limit(8);
      comments = data || [];
    } catch { /* engagement table optional */ }
    const notes = comments.filter((c) => c.comment_text && String(c.comment_text).trim()).slice(0, 6);
    if (notes.length) {
      lines.push("RECENT VIEWER COMMENTS (what the audience questions or pushes back on — reflect the questions, fix the misunderstandings):");
      for (const c of notes) lines.push(`- [${c.classification}] ${String(c.comment_text).slice(0, 180)}`);
    }
    return lines.join("\n");
  } catch {
    return null;
  }
}
