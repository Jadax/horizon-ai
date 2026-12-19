/**
 * CREATIVE FEEDBACK — turns real YouTube performance + viewer comments into
 * prompt context for the writer. This is the fast half of the self-improving
 * loop: title-pattern posteriors update weekly, but every new video can already
 * learn from the channel's own best-performing hooks and from what viewers
 * actually argued about in the comments.
 */
import { supabase } from "../supabase.js";

export async function getCreativeFeedback(nicheName) {
  if (!nicheName) return null;
  try {
    const { data: winners } = await supabase
      .from("pipeline_logs")
      .select("title,script,yt_views,yt_likes,yt_comments,yt_avg_view_percentage,title_pattern")
      .eq("niche", nicheName)
      .not("youtube_video_id", "is", null)
      .not("yt_views", "is", null)
      .order("yt_views", { ascending: false })
      .limit(5);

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

    const lines = [];
    if (winners?.length) {
      lines.push("PROVEN WINNERS ON THIS CHANNEL (real YouTube data — match their hook shape, specificity and pacing; do NOT copy their topics):");
      for (const w of winners) {
        const hook = String(w.script || "").split(/(?<=[.!?])\s+/).slice(0, 2).join(" ").slice(0, 220);
        const metrics = `${Number(w.yt_views || 0).toLocaleString()} views, ${Number(w.yt_likes || 0)} likes, ${Number(w.yt_comments || 0)} comments`;
        lines.push(`- "${w.title}" (${metrics}${w.title_pattern ? `, pattern=${w.title_pattern}` : ""}) — opening: "${hook}"`);
      }
    }
    const notes = comments.filter((c) => c.comment_text && String(c.comment_text).trim()).slice(0, 6);
    if (notes.length) {
      lines.push("RECENT VIEWER COMMENTS (what the audience questions or pushes back on — reflect the questions, fix the misunderstandings):");
      for (const c of notes) lines.push(`- [${c.classification}] ${String(c.comment_text).slice(0, 180)}`);
    }
    return lines.length ? lines.join("\n") : null;
  } catch {
    return null;
  }
}
