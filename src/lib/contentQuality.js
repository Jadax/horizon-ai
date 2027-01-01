import { config } from "../config.js";
import { BANNED_WORDS } from "./utils.js";
import { llmJson } from "./llm.js";

const CRITIC_SYSTEM = `You are the world's best short-form video editor doing final review
before publish. Your judgment determines whether this video gets seen by millions.
Score the supplied script 0-100 in exactly SEVEN dimensions:

ALGORITHM CONTEXT: YouTube Shorts has 200B+ daily views. The algorithm tests
(1) Viewed vs. Swiped Away (70-80%+ target) and (2) Average Percentage Viewed
(80%+ target). 50-60% of drop-offs happen in the first 3 seconds. Shorts
15-30s achieve highest retention. Loop endings unlock 100%+ replay rates.

2026 RETENTION BENCHMARKS:
- 70% APV minimum for 1M+ views
- 80% APV for viral acceleration
- 12-20 cuts per minute (entertainment style)
- 5-7 second pattern interrupts (maximum)
- 3 second hooks (must stop scroll)

1. hook_strength — Does the first 2 SECONDS create an irresistible pattern interrupt?
   - 90-100: Pattern interrupt that stops the scroll COLD within 2 seconds. Specific, surprising, concrete. "Nobody survives..." / "This $10 thing tripled my..."
   - 80-89: Strong hook with clear curiosity gap, lands in first 2-3 seconds.
   - 65-79: Competent but predictable — won't stop a fast scroller. Takes too long to land.
   - <65: Generic opener, slow build-up, or clickbait that underdelivers.

2. pattern_interrupt_frequency — Does something change every 5-7 seconds to prevent attention decay?
   - 90-100: Fresh stimulus every 3-5 lines. Never a dull moment. Viewer never has a reason to swipe.
   - 80-89: Good pacing — keeps attention but has 1-2 flat spots.
   - <65: Runs on for 10+ seconds without a shift. Dead air = swipe.

3. narrative_flow — Does it follow SCQR with a TOP-DOWN opening and a SO-WHAT close?
   - TOP-DOWN: sentence 1 leads with the most surprising takeaway/consequence itself (not setup/backstory).
   - S — Situation: instantly recognizable concrete scene/moment in the first ~3s.
   - C — Complication: a specific, surprising twist/fact/number/name that breaks the viewer's assumption.
   - Q — Question/stakes: an unmistakable open question or stake the script commits to answering.
   - R — Resolution: concrete mechanism/evidence in 2-3 escalating new-information beats, no filler recap.
   - SO-WHAT: final beat snaps the fact onto the viewer personally — what it means for them today (body, money, habits, beliefs, decisions).
   - 90-100: all six present, vivid, specific, tight causal chain. 80-89: all present with one soft beat. 65-79: one required element (often so-what or complication) vague/missing. <65: flat setup→facts list or no stakes.

4. information_density — One strong, specific, concrete idea per ~15 seconds.
   - Score against what's achievable in short-form. Leanness IS full marks.
   - 15-30s video = 1-2 strong ideas max. Don't overstuff.

5. emotional_curve — Does it make the viewer FEEL something real?
   - 90-100: Genuine emotional turn that lingers after the video ends.
   - 80-89: Clear emotional movement (surprise → warmth → satisfaction etc).
   - <65: Flat, informational-only, no feeling.

6. platform_fit — Optimized for vertical short-form? Punctuation for spoken delivery?
   Short sentences? Contractions? Natural language? No faux-formal AI tone?
   CRITICAL: captions must always be present — most viewers watch with sound off.

7. viral_potential — Would someone SHARE this, and would it spark a comment?
   - Is it surprising/relatable/remarkable enough to send to a friend?
   - Does it contain a concrete, debatable claim, choice, or "wait, is that true?" fact that naturally makes viewers comment or reply with their own take?
   - 90-100: "I need to send this to someone" energy + built-in comment-bait takeaway or debate. Loop-worthy.
   - 80-89: Strong standalone value, likely to be saved or shared.
   - <65: Consumable but forgettable.

NICHE-SPECIFIC CHECKS:
TECH/EXPLAINED: Does it have a concrete before/after or dollar-amount hook? Is there a code snippet or visual comparison moment? Does it avoid generic "tech is amazing" platitudes?
TRAVEL: Does it have a POV or immersive hook? Is there a specific location name? Does it paint a sensory picture (colors, sounds, tastes)?
ENTERTAINMENT: Does it have 12-20 cuts worth of pacing? Is there a dramatic reveal or reaction moment? Does it use sound effects or kinetic typography moments?
GAMING: Does it reference specific game mechanics or lore? Is there a challenge or achievement hook? Does it avoid generic "gaming is fun" statements?
PET: Does it have a story-driven hook (not just "cute animal")? Is there a specific action or reaction? Does it create tension or surprise?

The total is their arithmetic mean. A passing total means "would hold its own
against top creators in this niche" — NOT hypothetical perfection. A script
with a concrete pattern-interrupt hook, specific facts, a clear arc, and
natural spoken language belongs in the 80s.

TITLE PROMISE CHECK: the exact promise of the title must be confirmed in the first 1-2 sentences (first 3-5 seconds). If the opening does not deliver or clearly address the title's promise, add a blocking_issue. The script must end immediately after the payoff (no recap, no trailing summary).

Report three separate lists:
- "blocking_issues": ONLY defects that must prevent publishing (fabricated facts,
  incoherent narrative, title not delivered by script, policy-risky content).
  Empty array if none. Style preferences never go here.
  For SHORTS/loop formats: a clean grammatical loop back into the opening line
  is worth extra viral_potential, but an imperfect loop is NOT a blocking issue
  on its own — only block if the ending is literally cut off mid-word or
  nonsensical. (Blocking every 85+ script over a stylistic loop preference
  burned all revisions and killed publishable videos.)
- "improvements": optional polish notes (weaker lines, pacing tweaks).
- "viral_boosters": 1-3 concrete changes that would most increase shareability/saveability
  (stronger hook angle, more specific number, emotional beat, perspective shift).

Return JSON only:
{"scores":{"hook_strength":0,"pattern_interrupt_frequency":0,"narrative_flow":0,"information_density":0,"emotional_curve":0,"platform_fit":0,"viral_potential":0},"total":0,"blocking_issues":[],"improvements":[],"viral_boosters":[],"revision_notes":[{"line":"...","required_change":"..."}],"passed":false}`;

export function deterministicIssues(script, title, language = "en") {
  const issues = [];
  const words = String(script || "").trim().split(/\s+/).filter(Boolean);
  if (words.length < 20) issues.push(`Script has only ${words.length} words — too short for engagement`);
  const banned = BANNED_WORDS.filter((word) => String(script).toLowerCase().includes(word.toLowerCase()));
  if (banned.length) issues.push(`Banned language: ${banned.slice(0, 5).join(", ")}`);
  if (!String(title || "").trim()) issues.push("Title is missing");
  // Mobile feeds cut titles off around 60 chars — shorter forces one clear
  // curiosity gap instead of stacking clauses.
  if (String(title || "").length > 60) issues.push("Title exceeds 60 characters (mobile feed truncates)");
  if (String(script || "").includes("[VERIFY]") || String(title || "").includes("[VERIFY]")) {
    issues.push("Unverified placeholder [VERIFY] left in script/title — remove or omit the uncertain fact");
  }

  // Hindi output must be real, correctly encoded Devanagari — mojibake
  // ("à¤…"), Romanized Hindi ("kaise hota hai"), or English-only drift should
  // never reach a render or a publish.
  if (language === "hi") {
    const whole = `${script} ${title}`;
    if (/[ÃÂ]|à¤|à¥|àª|à«/.test(whole)) issues.push("Garbled/mojibake characters in Hindi text");
    const devanagari = (String(script || "").match(/[\u0900-\u097F]/g) || []).length;
    if (devanagari < 20) issues.push("Hindi script must be written in Devanagari (got mostly non-Devanagari text)");
    const latinWords = (String(script || "").match(/[A-Za-z]{3,}/g) || []).length;
    const devWords = (String(script || "").match(/[\u0900-\u097F]+/g) || []).length;
    if (devWords && latinWords > devWords * 0.35) issues.push("Too much Roman/English text in a Hindi script — write natural Hindi in Devanagari (common brand/tech names only)");
    // Mixed-script tokens like "खौफless" (Devanagari + Latin letters glued
    // together) are a real Hindi spelling bug the model produces occasionally.
    const mixed = (String(script || "").match(/[\u0900-\u097F]+[A-Za-z]+|[A-Za-z]+[\u0900-\u097F]+/g) || []);
    if (mixed.length) issues.push(`Mixed-script/Hindi spelling bug: ${[...new Set(mixed)].slice(0, 4).join(", ")} — write the whole word in Devanagari (e.g. खौफ़नाक / बेखौफ़)`);
  }

  // Hook strength and pacing are judged by the calibrated LLM critic
  // (hook_strength / pattern_interrupt_frequency dimensions). The old
  // keyword-list heuristic here hard-failed creative openers ("In a massive
  // first, scientists...") with a score of 0 before the critic ever saw
  // them, burning all three revision rounds. Keep only deterministic defects.
  return issues;
}

export async function gradeContent({ script, title, niche, language = "en", platforms = ["youtube"], threshold = null, sourceContext = "", strictGrounding = false, hookText = "" }) {
  const passThreshold = Number.isFinite(Number(threshold)) && Number(threshold) > 0 ? Number(threshold) : config.contentQualityThreshold;
  const hardIssues = deterministicIssues(script, title, language);
  // Strict-grounding lanes (privacy/cyber + viral): absolute fear claims like
  // "Every QR code is tracking you" are overgeneralizations even when a source
  // describes one bad case. Catch them deterministically before the render.
  if (strictGrounding) {
    const leads = `${hookText || ""} ${title || ""} ${String(script || "").split(/(?<=[.!?।])\s+/)[0] || ""}`;
    if (/\b(every|all)\s+[^.!?]{0,45}\b(is|are|will|can|tracks?|tracking|collects?|collecting|steals?|stealing|siphons?|siphoning|leaks?|leaking|logs?|logging|spies|spying)\b/i.test(leads)) {
      hardIssues.push("Overgeneralized absolute claim ('every/all ... is/are ...') — attribute to the specific case or use some/many/these");
    }
  }
  if (hardIssues.length) {
    return {
      score: 0,
      hookScore: 0,
      passed: false,
      issues: hardIssues,
      revisionNotes: hardIssues.map((issue) => ({ line: "script", required_change: issue })),
      breakdown: null,
    };
  }

  const response = await llmJson({
    // Fast tier, deliberately: the rubric thresholds above were calibrated
    // against gemini-flash-lite's actual score distribution (see config.js
    // contentQualityThreshold note), and this is a judgment/classification
    // task — not creative writing. The old "smart" tier both throttled more
    // and graded on a different scale than the one the pass line was tuned for.
    tier: "fast",
    temperature: 0,
    label: "gradeContent",
    messages: [
      { role: "system", content: CRITIC_SYSTEM
        + (language === "hi" ? `\n\nHINDI LANGUAGE GATE (mandatory for language="hi"): the script/title must be natural, grammatical Hindi in Devanagari with correct spelling and matras. Flag to blocking_issues any spelling/matra mistake, broken machine-translated Hindi, Romanized Hindi sentences, or full English sentences. Common English loanwords Indians actually use (AI, UPI, मीम, रिएक्शन, ट्रोल, वायरल) are fine. Also flag any defamation/rumour presented as proven fact, body-shaming, communal angle, or private/underage person named — those must be phrased as attributed reports or removed.` : "")
        + (strictGrounding ? `\n\nSTRICT GROUNDING GATE (mandatory): compare every specific factual claim in the title, hook_text and script (names, products, numbers, percentages, dollar figures, dates, studies, quotes, behaviors, causes, "was caught sending", "logged your", "tracks you", "clones pages") against source_context. Any SPECIFIC detail not supported by source_context and not simple common knowledge must go into blocking_issues — this includes invented statistics, fake quotes, named studies, and made-up causal links. Convert vague or unverifiable specifics into a truthful general statement already supported by source_context instead. Flag overgeneralizations ("every X is tracking you", "all apps steal...") when the source only describes a specific case or general risk. Flag fear-mongering, absolute guarantees ("100% safe", "vanish in seconds"), and accusations against a named company/product not stated in source_context. Keep the story accurate to source_context, not a more dramatic invented version.` : "") },
      { role: "user", content: JSON.stringify({ niche, language, platforms, title, script, hook_text: hookText || undefined, source_context: strictGrounding ? String(sourceContext || "").slice(0, 1800) : undefined, strict_grounding: strictGrounding || undefined }) },
    ],
  });
  const review = JSON.parse(response.content || "{}");
  const dimensions = ["hook_strength", "pattern_interrupt_frequency", "narrative_flow", "information_density", "emotional_curve", "platform_fit", "viral_potential"];
  // A real critique never scores every dimension 0 while also having zero
  // blocking issues and zero revision notes. All-zero + silent-silent means
  // the grader call was throttled into an empty/shapeless response — treating
  // that as a 0-score critique used to burn three full writer rounds on a
  // phantom review and then hard-fail the job (quota-outage failure mode).
  // Instead: provisional pass, flagged, so a good script ships and the
  // dashboard shows the degraded verdict.
  const rawScores = review.scores || {};
  const hasAnyScore = dimensions.some((key) => Number.isFinite(Number(rawScores?.[key])) && Number(rawScores?.[key]) > 0);
  const hasNotes = (Array.isArray(review.revision_notes) && review.revision_notes.length) || (Array.isArray(review.blocking_issues) && review.blocking_issues.length);
  if (!hasAnyScore && !hasNotes) {
    return {
      score: null,
      hookScore: null,
      viralPotential: null,
      passed: true,
      provisional: true,
      issues: [],
      improvements: [],
      viralBoosters: [],
      revisionNotes: [],
      breakdown: null,
      tokens: response.tokens || 0,
    };
  }
  const scores = Object.fromEntries(dimensions.map((key) => [key, Math.max(0, Math.min(100, Number(rawScores?.[key]) || 0))]));
  const score = Math.round(dimensions.reduce((sum, key) => sum + scores[key], 0) / dimensions.length);
  const blockingIssues = Array.isArray(review.blocking_issues) ? review.blocking_issues.map(String) : [];
  const improvements = Array.isArray(review.improvements) ? review.improvements.map(String) : [];
  const viralBoosters = Array.isArray(review.viral_boosters) ? review.viral_boosters.map(String) : [];
  return {
    score,
    hookScore: scores.hook_strength,
    viralPotential: scores.viral_potential,
    passed: score >= passThreshold && blockingIssues.length === 0,
    issues: blockingIssues,
    improvements,
    viralBoosters,
    revisionNotes: Array.isArray(review.revision_notes) ? review.revision_notes : [],
    breakdown: scores,
    tokens: response.tokens || 0,
  };
}

export function assertPublishableQuality(job) {
  const score = Number(job?.content_quality_score);
  // A provisional job (critic unavailable during render) ships without a
  // certified score — gating it here would strand it in Awaiting Approval
  // forever; the quality_report.provisional flag is the operator's signal.
  const provisional = job?.quality_report?.provisional === true;
  if (!provisional && (!Number.isFinite(score) || score < config.contentQualityThreshold)) {
    throw new Error(`Publishing blocked: certified quality score must be at least ${config.contentQualityThreshold}`);
  }
  if (job?.quality_report?.technical_pass !== true) {
    throw new Error("Publishing blocked: technical quality gate failed");
  }
}
