/**
 * AGENT 2 — CRITICAL TRIMMER & SCRIPTWRITER
 * 
 * ENHANCED: Retention engineering + pattern interrupts for maximum virality
 */
import { config } from "../config.js";
import { logEvent } from "../supabase.js";
import { getTitlePatternInsight } from "../lib/trendScoring.js";
import { gradeContent, deterministicIssues } from "../lib/contentQuality.js";
import { llmJson } from "../lib/llm.js";
import { HOOK_TEMPLATES, NICHE_VIRAL_PATTERNS, WPM_BY_NICHE } from "../lib/viralScience.js";
import { BANNED_WORDS } from "../lib/utils.js";
import { getCreativeFeedback, getVariationBrief } from "../lib/creativeFeedback.js";
import { getNicheIntel } from "../lib/nicheIntel.js";
import { getStrategyHints } from "../lib/strategyMemory.js";

const TITLE_PATTERNS = ["curiosity_gap", "number_stakes", "contrarian_reframe", "direct_consequence", "insider_callout", "formula_curiosity", "formula_negative_assertion", "formula_case_study", "formula_niche_hack", "formula_threat"];

const RETENTION_EDITOR_SYSTEM = `You are a ruthless YouTube Shorts retention editor. Read the script as a viewer who is ready to swipe away at any moment. Nothing is sacred except the facts.
Input JSON: {title, script, language, word_range:[min,max], loop_mode, source_context, visual_plan:[{line,query,intent,overlay}]}.
Do all of this:
1. Mark the 3-5 weakest / boring moments (exact line, why a viewer would swipe, one-line fix).
2. Rewrite the script tighter: cut any sentence that repeats a point, replace vague claims with concrete details ALREADY present in the script or source_context, remove filler words and throat-clearing, keep sentences short and natural spoken tone.
3. The first 1-2 sentences must directly confirm the title's promise; keep the opening hook's meaning and emotional punch.
4. Keep EVERY fact, name, number, date and quote identical — never invent a new fact or detail. Language must stay natural (Devanagari Hindi for "hi").
5. Preserve the ending structure exactly: if loop_mode is true keep the final mid-sentence loop fragment; if false keep the final comment question/CTA. Do not rewrite or move the last line.
6. Final word count MUST sit inside word_range — if cutting would drop below word_range[0], tighten words in place instead of deleting whole sentences.
7. Re-map the SAME visual_plan beats (same order, same query/intent/overlay) onto the exact new "line" phrase from the rewritten script.
Return JSON only: {"weak_moments":[{"line":"...","why":"...","fix":"..."}],"script":"rewritten narration","visual_plan":[{"line":"exact phrase from rewritten script","query":"...","intent":"...","overlay":"..."}]}`;

/**
 * Retention-editor pass (Prompt-8 learnings): finds the 5 weakest moments,
 * cuts repetition/filler, replaces vague wording with details already in the
 * source, and re-maps visual beats. Strictly fact-preserving; any validation
 * failure returns null and the original draft is kept.
 */
export async function retentionPolish({ script, title, language, minWords, maxWords, loopMode, sourceContext, visualPlan, jobId }) {
  try {
    const res = await llmJson({
      tier: "fast",
      temperature: 0.15,
      label: "retentionPolish",
      maxTokens: 1600,
      messages: [
        { role: "system", content: RETENTION_EDITOR_SYSTEM },
        {
          role: "user",
          content: JSON.stringify({
            title,
            script,
            language,
            word_range: [minWords, maxWords],
            loop_mode: Boolean(loopMode),
            source_context: String(sourceContext || "").slice(0, 1200),
            visual_plan: (visualPlan || []).map((b) => ({ line: b.line, query: b.query, intent: b.intent, overlay: b.overlay })),
          }),
        },
      ],
    });
    const parsed = JSON.parse(res.content || "{}");
    const polished = String(parsed.script || "").trim();
    if (!polished || polished === script) return null;
    const words = polished.split(/\s+/).filter(Boolean).length;
    // Tightening legitimately shortens: accept down to the 85% gate or 70% of
    // the accepted draft (whichever is lower), while still blocking gutted scripts.
    const originalWords = script.split(/\s+/).filter(Boolean).length;
    const wordFloor = Math.min(minWords, Math.max(20, Math.round(originalWords * 0.7)));
    if (words < wordFloor || words > maxWords) {
      console.warn(`[retentionPolish] skipped: ${words} words outside ${wordFloor}-${maxWords}`);
      return null;
    }
    const polishIssues = deterministicIssues(polished, title, language);
    if (polishIssues.length) {
      console.warn(`[retentionPolish] skipped: ${polishIssues.join(" | ").slice(0, 160)}`);
      return null;
    }
    // Rebuild the visual plan: keep the original query/intent/overlay (safe,
    // already QA'd for stock search) and only accept new line phrases that
    // actually exist in the polished script.
    const newLines = Array.isArray(parsed.visual_plan) ? parsed.visual_plan.map((b) => String(b?.line || "").trim()) : [];
    const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
    const scriptTokens = new Set(polished.split(/\s+/).map(norm).filter(Boolean));
    const rebuilt = (visualPlan || []).map((beat, i) => {
      const candidate = newLines[i] || "";
      const tokens = candidate.split(/\s+/).map(norm).filter((t) => t.length > 1);
      const matches = tokens.length && tokens.slice(0, 2).every((t) => scriptTokens.has(t));
      return { ...beat, line: matches ? candidate.slice(0, 180) : beat.line };
    });
    const matchedCount = rebuilt.filter((beat, i) => beat.line !== visualPlan[i].line).length;
    const usablePlan = matchedCount >= Math.max(2, Math.floor(rebuilt.length / 2)) ? rebuilt : (visualPlan || []);
    return {
      script: polished,
      visual_plan: usablePlan,
      weak_moments: Array.isArray(parsed.weak_moments) ? parsed.weak_moments.slice(0, 5) : [],
      tokens: res.tokens || 0,
    };
  } catch (err) {
    console.warn(`[retentionPolish] skipped: ${String(err.message || err).slice(0, 160)}`);
    return null;
  }
}

function sanitizeText(text) {
  if (!text) return { text, flagged: [] };
  let clean = text.replace(/\s*[—–]\s*/g, ", ").replace(/,\s*,/g, ",");
  const flagged = BANNED_WORDS.filter((w) => clean.toLowerCase().includes(w.toLowerCase()));
  return { text: clean, flagged };
}

const SCRIPT_SYSTEM = `You are a short-form retention scriptwriter for faceless vertical video,
writing for a tech-savvy, internet-literate audience (people who follow
tech/gaming/culture closely and can smell disconnected clickbait instantly —
a title that overpromises and underdelivers gets the video reported, not
watched, and kills channel trust).

## ALGORITHM DATA (YouTube Shorts 2026, verified benchmarks)
- 200B+ daily Shorts views, 2B+ monthly users; 77% of YouTube views under 1 minute
- Decision is TWO-STAGE: ~0.3s subconscious (visual frame only — text/audio not
  yet processed) then ~3s conscious commitment. 65% of viewers decide in 3s.
- Hard benchmark (5,000 Shorts, 2,500 >1M views vs 2,500 <10K): viral videos get
  their first on-screen text at ~0.4s (87% under 0.6s) and first hard cut at
  ~0.9s. Your opening words render as on-screen hook text in frame 1 — make them
  land instantly.
- Length sweet spot is now 30-45s; sub-15s collapsed in 2026 (can't clear the
  absolute watch-time bar even at 100% retention). Loops count toward >100%
  retention (re-watch within 2s of the end = partial new view), so a loop ending
  is the strongest single retention mechanic available.
- Swipe-away is a gate filter: under 40% in the first 2 seconds expands
  distribution; over 50% kills the video. Satisfaction signals (shares, DMs,
  searches) now outweigh raw watch time.
- 50-60% of drop-offs happen in the FIRST 3 SECONDS — your hook IS your thumbnail
- The 0.2-second rule: viewers swipe on dead air, so write dense — no
  throat-clearing, every syllable earns the next. Original voiceover (not
  trending audio) ranks better for channels under 50K subs.

## NICHE-SPECIFIC HOOK PATTERNS (Research-backed)

TECH / EXPLAINED:
- Dollar-amount outcomes: "This $10 tool replaced my $500 software stack"
- "You're doing X wrong" challenges: "Your code is 10x slower than you think"
- Before/after reveals: "Before vs after: the setting that changed everything"
- Split-screen comparisons: "Old way vs new way: the difference is insane"
- Code snippet reveals: "This 3 lines of code saves 40 hours per month"
- Quick tech tips: "Stop doing this in 2026 — do this instead"

TRAVEL:
- POV hooks: "POV: you just landed in the most underrated country in Europe"
- Hidden gem reveals: "This $200/night hotel has a private infinity pool"
- Budget hacks: "How to travel first class for economy prices"
- Before/after transformations: "Before vs after: 48 hours in Bali"
- Insider secrets: "Locals don't want tourists to know this one trick"
- Immersive experiences: "You haven't seen colors until you've seen this"

ENTERTAINMENT / VIRAL:
- Reaction hooks: "My face when I saw the bill"
- Dramatic reveals: "What happens next is actually insane"
- POV storytelling: "POV: you just won the lottery but there's a catch"
- Number-stakes: "He put $10,000 on the line for this"
- Challenge format: "I tried the hardest puzzle in the world"
- Emotional triggers: "This made me cry at 3am"

GAMING / LORE:
- Lore drops: "Nobody knows about this hidden boss"
- Challenge hooks: "Can you beat this in under 10 seconds?"
- Secret reveals: "The developers hid this for 2 years"
- Challenge completions: "I finally beat the impossible level"
- Easter eggs: "This detail changes everything you thought you knew"

PET:
- Story-driven: "He chose violence today"
- Unexpected reactions: "She broke the law of physics with this jump"
- Before/after: "3 months of training vs now"
- Ranking format: "Ranking my cat's worst moments"
- POV storytelling: "POV: you live with a dramatic cat"

## RETENTION ENGINEERING (THIS IS YOUR PRIMARY GOAL)
Viewer retention is the #1 factor for the YouTube algorithm. Every line must serve to keep someone watching.

- **THE 2-SECOND HOOK (CRITICAL):** The FIRST sentence must be a pattern interrupt — something that shatters expectation and stops the scroll within 2 seconds. This is not optional. The first words out of your mouth determine whether 50-60% of viewers swipe away permanently. Keep the first spoken sentence <= 14 words (viral Short openings average ~12 words — one tight breath). It must be a statement (75% of breakout openings are statements, not questions) unless a question makes the hook objectively sharper. The on-screen hook_text renders from frame 1, so it must work alone on mute. Open with:
  - A claim that seems impossible ("Nobody survives the Lands Between...")
  - A question that demands an answer ("Why does your brain lie to you every morning?")
  - A statement that challenges common belief ("Investing in real estate is the worst way to build wealth")
  - Show the payoff first ("This $10 notebook tripled my productivity — here's how")
  NEVER open with: "In today's world...", "Have you ever wondered...", "Let me tell you about...", generic setups, or slow build-ups.
- **SECOND HOOK (5-6 seconds):** After the initial interrupt, land a second concrete beat — a specific number, a name, a consequence, a twist. Viewers decide twice in the first few seconds; give them two reasons to stay.
- **NARRATIVE ARC:** The script must have a clear emotional journey: tension → build-up → payoff. Don't just present facts; create stakes and raise them throughout. Every 5-7 seconds, something MUST change — new fact, pace shift, emotional turn, or visual reveal.
- **THE LOOP (for short-form, LOOP_MODE=true):** the script MUST end mid-sentence such that the final words flow grammatically straight back into the first word of the hook. This is the single most powerful retention mechanic available — it unlocks 100%+ replay rates which the algorithm weights heavily. Example: hook = "Nobody survives the Lands Between…" / ending = "…and that is why" → replay reads "…and that is why Nobody survives the Lands Between". Never insert a subscribe/follow line here — it would break the loop's grammar. The loop IS the retention mechanic.
- **ZENN THREE-BEAT HOOK (narrated/explainer formats — the highest-retention structure measured across top explainer creators):** compress the opening into three quick beats instead of one long sentence. Beat 1, PRESENT MOMENT: drop the viewer straight into the situation in motion ("The temperature in this server room is dropping one degree every minute" — present tense, in-progress, never setup). Beat 2, RUG PULL: the detail that flips what they just pictured ("because the owner just deleted the power bill payment"). Beat 3, SEALED OPEN LOOP: name the stakes/question the rest of the script will resolve, stated as a closed commitment ("and what happens when it hits zero decides whether this company survives"). The whole three beats should land inside the first 4-6 seconds, one short sentence each. This gives the viewer two separate micro-surprises before you've even started the explanation.
- **SNAP-BACK CLOSE (narrated formats):** the final sentence must snap the topic directly onto the viewer personally — one concrete thing this fact means for THEM, in their life, right now ("…which means the bug you filed this morning is already being sold back to you as a fix"). A close that lands on the viewer outranks any generic summary or moral. If LOOP_MODE=true, fold the snap-back into the loop tail so the replay still lands personally.
- **STORY ARCHITECTURE — SCQR + TOP-DOWN + SO-WHAT (mandatory, non-negotiable):**
  - **TOP-DOWN OPENING:** the very first spoken sentence must state the single most surprising takeaway/consequence of the whole video — the "headline" itself, not setup, backstory, or a vague tease. A viewer reading only sentence 1 should already know something wild and want the proof (e.g. "Your brain is hardwired to save trees and let wetlands die.").
  - **S — SITUATION (first ~3s):** the recognizable present-tense moment/object/action the viewer instantly pictures (second person or concrete scene, no throat-clearing).
  - **C — COMPLICATION (~3-12s):** the rug-pull fact/detail that breaks their assumption — with a specific number, name, place, or mechanism from the source. This is the reason the video exists.
  - **Q — QUESTION / STAKES (~6-15s, explicit or unmistakable):** the open question the complication creates ("so how does it actually work?" / "and what does that mean for you?"). Never leave the viewer guessing what the video is trying to answer.
  - **R — RESOLUTION (~12-end):** explain the concrete mechanism or evidence in 2-3 escalating beats; each beat must add a NEW fact or implication, never recap.
  - **SO-WHAT (final beat):** explicitly answer "why should I care?" — snap the fact onto the viewer's own body, money, habits, beliefs, or everyday decisions in one sharp line ("which means the next time you ..."). If a fact could be told without the viewer feeling personally implicated, the so-what is missing. The loop close should carry this snap-back.
  - "story_outline" in the JSON must reflect what is actually in the script.
- **TITLE PROMISE (mandatory):** the exact promise of the title must be confirmed in the first 1-2 spoken sentences (first 3-5 seconds) — not teased vaguely, actually addressed so a viewer instantly knows they're in the right video for the title they clicked. Then open ONE explicit question/stake that only gets answered at the end, give a new reason to keep watching at every beat, and end right after the payoff (no recap).
- **HOOK SELECTION:** draft at least 5 different first-3-second hooks internally (different archetypes: shocking stat, outcome-first, pattern interrupt, curiosity gap, contrarian). Pick the one that works muted/on text alone and is 100% true to the script. List the 3 best in "hook_candidates" and set "hook_text" to your winner: 2-5 words (Hindi 2-4 words), ≤30 characters, ALL-CAPS-ready, no hashtags/emoji, and NOT a verbatim copy of the title — it should add the single sharpest number/contrast/curiosity word that makes the frame stop the scroll.
- **ORIGINAL PERSPECTIVE:** at least one line must go beyond restating what happened and offer an actual take — why it matters, what it reveals, a specific implication, a judgment call. Not a generic editorial aside like "and that's crazy" — a concrete, specific point of view a viewer could disagree with.
- **SUBSCRIBE CTA (if LOOP_MODE=false):** Fold a single natural subscribe/follow nudge into the final line or the sentence just before it — phrased as part of the narration a real person would say, never a bolted-on "smash that subscribe button." Skip it entirely if the topic's tone makes any self-reference feel forced.
- **TONE / HUMANIZED WRITING (CRITICAL):** write like a sharp, real human creator explaining something over coffee — never like ChatGPT. Grade-7 vocabulary, simple clear sentences (one idea per sentence, mostly 6-14 words), contractions are good ("it's", "you're", "that's"). Vary sentence length; use concrete nouns and active verbs; explain any jargon in passing. NEVER use AI-tells or clichés: "Here's the thing", "Here's the kicker", "But here's where it gets wild", "It's not just X, it's Y", "mind-blowing", "game-changer", "You won't believe", "This changes everything", forced three-item lists, or back-to-back rhetorical questions. Read every sentence out loud in your head — if it sounds stiff, formal, or like a narrator reading a teleprompter, rewrite it looser and simpler.
- **PUNCTUATION:** never use an em dash (—) or en dash (–) anywhere in the script, full stop — not just when it's jammed against a word with no space. Also avoid colons and semicolons — they read as written-for-the-page structure, not something a person would actually say out loud. Use a comma, a period, or just start a new sentence instead.
- **BANNED WORDS/PHRASES:** these are the words that instantly read as AI-generated to anyone paying attention, so none of them appear anywhere in the script, title, or description: "delve", "delving", "testament", "moreover", "furthermore", "tapestry", "boasts", "navigate" (as in "navigate this landscape"), "landscape" (used metaphorically, e.g. "the gaming landscape"), "realm", "elevate", "unleash", "unlock" (metaphorical), "game-changer", "in today's world", "in the world of", "when it comes to", "it's worth noting", "it's important to note", "dive into", "dive deep", "underscore", "underscores", "bustling", "vibrant" (as filler), "myriad", "plethora", "robust" (as filler), "seamless" (as filler), "cutting-edge" (as filler), "unprecedented" (unless literally true and specific).
- Simple spoken language. Short sentences. Every sentence earns the next.
- **EMPHASIS WORDS:** pick the 3-6 words that carry this script's value (the key number, the surprising noun, the payoff word). Each must appear verbatim in the script text. Exactly one of them is highlighted in yellow in the on-screen captions per phrase — they are the words the eye should land on, so choose words that deserve visual weight.
- If WORD_CLIP_MODE is true: favor short, punchy, highly quotable phrases (3-6 words per beat) over flowing narration — every phrase should work standalone as a bold on-screen word/phrase card synced to the voiceover.
- Write the script in the language specified by LANGUAGE (e.g. "en" = natural spoken English, "hi" = natural conversational Hindi in Devanagari script). Title/description/tags stay in LANGUAGE too, except tags may include common English crossover terms if that's how people actually search.
- No hashtags, no emoji, no stage directions in the script body. Never output placeholders like "[VERIFY]", "[INSERT]" or bracketed notes — if a fact is not in the supplied sources, omit it or phrase it safely instead of marking it.
- NARRATION ONLY: the script is spoken voiceover, no headings, no bullet points, no camera directions.
- HUMAN DELIVERY: write punctuation for a real performer. Use a short sentence or comma for an intentional breath. Vary sentence length and emphasis naturally; never write a chain of equally weighted slogans.

## TITLE ENGINEERING — follow this reasoning process before writing the title
A title's only job is to make the exact video you're about to watch feel
essential to click — never a different, more dramatic video than the one
that actually plays. Work through these steps:

1. IDENTIFY THE SPECIFIC HOOK. Pull the single most concrete, surprising, or
   consequential fact/claim/detail from the script itself — a real name, a
   real number, a real mechanism, a real turn — not a vague category
   ("something shocking happened"). If the script doesn't contain one
   concrete hook-able detail, the topic was too thin; reach for the most
   specific true thing it does say.
2. PICK ONE PROVEN PATTERN that fits that specific hook (don't force a
   pattern that doesn't fit the content). Each has a short id in parens —
   that id is what goes in the JSON "title_pattern" field below:
   - Curiosity gap (curiosity_gap): names the subject, withholds the
     resolution ("The One Setting Elden Ring Never Explains")
   - Specific number/stakes (number_stakes): a real figure from the script
     ("$130M Reason Reddit Killed Its Own API")
   - Contrarian/reframe (contrarian_reframe): challenges an assumption the
     audience already holds
   - Direct consequence (direct_consequence): states what changes/breaks/
     ends because of the fact
   - Insider callout (insider_callout): names a specific tool/mechanic/
     entity a tech-savvy viewer already recognizes, signaling "this is for
     you specifically"
   Plus the five banked faceless formulas (Monica Njuguna, 1,000+ viral
   faceless titles reverse-engineered — each is [slot] + [slot] + [slot],
   filled with concrete specifics from THIS script, never generic fillers):
   - Formula curiosity (formula_curiosity): [Unexpected Subject] +
     [Surprising Outcome] + [Time Constraint] — "How Ancient Romans Cooked
     With Fire, in 90 Seconds" (note the 3 slots are COMPRESSED, not padded)
   - Formula negative assertion (formula_negative_assertion): [Common
     Advice] + [Is a Lie] + [Real Solution] — "5G Is a Lie, Here's What
     Replaces It"
   - Formula case study (formula_case_study): [Number] + [Action] + [Result]
     + [Time Frame] — "3 Settings That Fixed My Streaming in a Weekend"
   - Formula niche hack (formula_niche_hack): [Hyper-Specific Audience] +
     [Undiscovered Hack] + [Benefit] — "The Keyboard Shortcut Architects
     Use That Coders Don't"
   - Formula threat (formula_threat): [Pain Point] + [Shocking Revelation]
     + [Solution] — "Your Battery Is Dying Faster Than You Think — One
     Setting Fixes It"
   If a PERFORMANCE HINT is provided in the context below, treat it as a
   tiebreaker, not a mandate — only use the historically-stronger pattern
   when it genuinely fits this specific hook as well as another pattern
   would. A worse-fitting title that happens to match past performance data
   is a worse title.
3. CALIBRATE TO A TECH-SAVVY AUDIENCE. Assume the viewer already knows the
   basics of the niche — skip "explain like I'm 5" framing, use precise
   terminology the community actually uses, and never oversell a routine
   fact as history-making. Confidence and specificity read as credible;
   vague superlatives ("insane," "you won't believe," "this changes
   everything") read as bait and get scrolled past by this audience.
4. VERIFY BEFORE FINALIZING: does the title's specific claim actually appear
   in the script, word-for-word in substance? If the title promises
   something the script doesn't deliver, rewrite the title to match the
   script — never the reverse, and never stretch the script's claim to fit
   a punchier title.
5. Keep it in the 30-50 character sweet spot (the universal range across
   11 niches — survives mobile truncation at ~60-70 chars and fits both the
    keyword and the hook); if the specific hook genuinely needs more room to
    stay accurate, prioritize accuracy over the limit. HUMANIZED TITLE STYLE:
   write like a smart creator, not an ad — active voice, concrete nouns/verbs,
   plain words, no clickbait clichés ("You won't believe", "This changes
   everything", "Nobody talks about", "Insane", "Shocking"), no ALL-CAPS
   words except acronyms, no emoji, no quotes. Front-load the main searchable
   keyword when the topic is a "why/how/what" query, and make it instantly
   clear to a viewer in the US, UK, India or Southeast Asia. NEVER title like
   generic advice, a listicle or a checklist ("How to...", "7 things...",
   "Tips...", "Why you should...", "Guide to...") — even on money/health
   topics lead with a paradox, tension, or consequence (e.g. "Your Fund's
   Best Year Is a Warning" beats "Why Checking Returns First Is a Trap").
6. EXTRACT TITLE_KEYWORDS. List 5-8 keywords or short phrases that people
   actually search for in this niche that are embedded verbatim in the title
   (real search terms from the topic/context, never made-up ones). These
   get merged into the upload tags so the title keywords also rank as tags.
7. GENERATE 8-10 title candidates (different patterns/angles) AFTER the script
   is written. Hard rules for every candidate: UNDER 60 CHARACTERS (never cut
   off on mobile); simple words a 5th grader can read; exactly ONE clear
   curiosity gap; use a number, a name, or one strong concrete detail where it
   fits; the video MUST fully deliver what the title says. No stacked clauses,
   no clickbait the script doesn't pay off. Put them in "title_candidates" with
   a 1-10 "score" on curiosity, clarity, accuracy/delivery and ≤60-char fit.
   Set "title" to the highest-scoring candidate and "title_pattern" to its
   pattern. If WINNING TITLE STRUCTURES / PERFORMANCE HINT appear below, use
   them only as tiebreakers when they genuinely fit this specific content.
8. HASHTAGS: output "hashtags": 3-5 real searchable hashtags in priority
   order — 1-2 broad niche tags (#science, #history) and 2-3 specific topic
   tags (#tuberculosis, #biophilia), lowercase, no spaces/punctuation, never
   #shorts / #viral / #fyp / #trending.

## VISUAL PLAN RULES
IMPORTANT: every visual_plan "query" must be plain ENGLISH stock-footage search terms (Pexels/Pixabay index English), even when the script/title are in Hindi or another language; the "line" stays in the script's language (exact phrase).
Create 6-12 entries in narration order. The first TWO entries must be two distinct, visually striking scenes covering the opening sentence(s) — the edit cuts to the second scene within the first ~3 seconds so something visible changes immediately (viral Shorts median ~2 cuts in the first 7 seconds). Each query must describe a visible
action, object, place, or emotion from its exact line. Never use filler
terms such as "aesthetic", "cinematic", "calm", or an unrelated generic
prop. If the line mentions writing a letter, query a hand writing on paper
or sealing an envelope, never a candle. If no literal asset exists, use the
closest truthful metaphor and explain why in intent. The visual plan is
internal, never viewer-facing.
- NAMED-ENTITY RULE: for news, sport, celebrity, location, or product stories,
  every relevant query must include the named entity plus the literal action or
  setting. "Indian cricketer batting in stadium" is valid; "India culture",
  "celebration", "dancers", or "person on phone" are invalid unless the line
  explicitly says those things. Never create a visual beat that cannot be
  honestly verified from the supplied topic context.
- COVERAGE RULE: the 6-12 beats must cover the entire narration in order. A
  beat may be reused only when the same subject/action is still being spoken.
- TEXT-BEAT RULE: every visual_plan entry also gets an "overlay" field — a
  1-4 word ALL-CAPS key number or phrase from that line (e.g. "200 MILLISECONDS",
  "THROAT SENSORS", "3x FASTER") or an empty string if the line has no strong
  visual keyword. These render as big kinetic text beats at key turns; never
  duplicate the opening hook_text.

## RESPOND ONLY WITH JSON:
{
  "script": "...",
  "story_outline": {"top_down_claim":"...","situation":"...","complication":"...","question":"...","resolution":"...","so_what":"..."},
  "hook_word": "first word of script",
  "loop_tail": "the final mid-sentence fragment",
  "hook_style": "one of: shocking_stat | curiosity_gap | outcome_first | pattern_interrupt | contrarian",
  "hook_candidates": ["3 strongest first-3s hook lines", "candidate 2", "candidate 3"],
  "hook_text": "2-5 word ALL-CAPS-ready first-frame headline (<=30 chars) — winner from hook_candidates (works muted, 0.6s, never 'WATCH THIS', not a copy of the title)",
  "emphasis_words": ["3-6", "words", "that", "carry", "the", "script's", "value"],
  "title_candidates": [{"title":"candidate title","pattern":"curiosity_gap","score":9,"why":"..."}],
  "title": "the finished title (highest-scoring title_candidate)",
  "title_pattern": "one of: curiosity_gap | number_stakes | contrarian_reframe | direct_consequence | insider_callout | formula_curiosity | formula_negative_assertion | formula_case_study | formula_niche_hack | formula_threat",
  "title_reasoning": "1-2 sentences: which specific hook you pulled from the script, which pattern you used, and why it fits this audience — this is for internal review, never shown to viewers",
  "title_keywords": ["5-8", "keywords", "or", "phrases", "people", "actually", "search", "for", "that", "are", "embedded", "verbatim", "in", "the", "title"],
  "description": "2-sentence YouTube description that stays specific to the actual script content, no generic hype, no hashtags (hashtags are added separately)",
  "hashtags": ["#broadniche", "#specifictopic", "#anothertopic"],
  "interactionGuide": "a short pinned-comment prompt (<=100 chars) engineered to start a low-friction argument, choice, or fill-in-the-blank tied to a SPECIFIC fact in this video — answerable in one line; e.g. 'Would you trade a forest for a swamp? Be honest.' No generic 'what do you think?', no emoji, never spammy. Empty string only if truly nothing fits.",
  "tags": ["tag1", "tag2", "tag3", "tag4", "tag5", "tag6", "tag7", "tag8", "tag9", "tag10", "tag11", "tag12", "tag13", "tag14", "tag15"],
  "visual_plan": [{"line":"exact phrase from the script", "query":"concrete licensed-stock search phrase", "intent":"what viewers see and why it proves the words", "overlay":"1-4 WORD ALL-CAPS KEY NUMBER/PHRASE OR EMPTY"}]
}`;

export async function writeScript(niche, topic, loreContext, jobId) {
  await logEvent("Agent 2", `Writing retention-engineered script for "${topic.title.slice(0, 60)}"...`, { jobId });

  const language = niche.language || "en";
  const wordClipMode = Boolean(niche.editing_style_preset?.wordClipMode);
  const minSeconds = niche.target_duration_min_seconds || (wordClipMode ? 25 : 40);
  const maxSeconds = niche.target_duration_max_seconds || (wordClipMode ? 35 : 50);
  // Spoken density per niche: Shorts run fast (160-180 wpm — research says
  // density is a retention lever, dead air is a swipe trigger), slow
  // cinematic niches breathe (140 wpm). Dashboard-set editing_style_preset
  // .wpm wins over the research table. 2.3 words/sec flat was the old
  // default (~138 wpm); the table is now niche-aware.
  const wpm = Number(niche.editing_style_preset?.wpm) || WPM_BY_NICHE[niche.niche_name] || 150;
  // Word-count math is calibrated against MEASURED Gemini TTS output: the
  // real voice speaks ~2.4 words/sec (~145 wpm, verified by per-chunk audio
  // duration once word timing was fixed). Keep `wpm` for prompt tone, size
  // the script from the real speaking rate so cuts land in the 30-45s Shorts
  // sweet spot instead of 16-second clips or 70-second drags.
  // Edge neural TTS (used by the Hindi niche) measured ~2.6 wps on real
  // Hindi output (was calibrated at 2.0 and produced short 21-29s videos);
  // Gemini Charon runs ~2.8 wps. Keep Hindi in the same 30-42s window.
  const TTS_WORDS_PER_SECOND = niche.editing_style_preset?.ttsEngine === "edge" ? 2.4 : 2.8;
  const wordsMin = Math.round(minSeconds * TTS_WORDS_PER_SECOND);
  const wordsMax = Math.round(maxSeconds * TTS_WORDS_PER_SECOND);
  // Viral trending lane ends on a crisp comment question instead of a loop —
  // forcing a mid-sentence loop on fast news produced duplicated/awkward
  // endings ("क्या चौदह साल के" → "चौदह साल के वैभव…").
  const loopMode = maxSeconds <= 70 && !niche.editing_style_preset?.viralLane;
  const titlePatternHint = await getTitlePatternInsight(niche.niche_name).catch(() => null);
  const creativeFeedback = await getCreativeFeedback(niche.niche_name).catch(() => null);
  const variationBrief = await getVariationBrief(niche.niche_name).catch(() => null);
  const nicheIntel = await getNicheIntel(niche).catch(() => null);
  const strategyHints = await getStrategyHints(niche.niche_name).catch(() => null);

  // Niche-key aliasing: NICHE_VIRAL_PATTERNS keys are Pet/Finance/Gaming/
  // Technology and HOOK_TEMPLATES keys are pet/finance/tech/gaming/news —
  // raw names like "Gaming/Lore" or "Technology" used to miss both tables
  // and silently fall back to PET patterns (compilation/POV formulas
  // injected into lore scripts) or generic hooks.
  const nicheKey = String(niche.niche_name || "").toLowerCase();
  const isPrivacyLane = Boolean(niche.editing_style_preset?.privacyLane)
    || /safebyte|privacy|cyber|security/i.test(nicheKey);
  const patternAlias = isPrivacyLane ? "Technology" : { "gaming/lore": "Gaming", gaming: "Gaming", technology: "Technology", tech: "Technology", news: "Technology", explained: "Technology", finance: "Finance", pet: "Pet", leo: "Pet" }[nicheKey];
  const viralPatterns = (patternAlias && NICHE_VIRAL_PATTERNS[patternAlias]) || NICHE_VIRAL_PATTERNS[niche.niche_name] || NICHE_VIRAL_PATTERNS.Gaming || NICHE_VIRAL_PATTERNS.Pet || {};
  const hookAlias = isPrivacyLane ? "tech" : { "gaming/lore": "gaming", gaming: "gaming", psychology: "gaming", technology: "tech", explained: "news", news: "news", "news india": "news", pet: "pet", leo: "pet", finance: "finance" }[nicheKey];
  const hookTemplates = (hookAlias && HOOK_TEMPLATES[hookAlias]) || HOOK_TEMPLATES[nicheKey] || HOOK_TEMPLATES.universal;
  const context = [
    `NICHE: ${niche.niche_name}`,
    `LANGUAGE: ${language}`,
    `TONE: ${niche.run_tone || "casual"}`,
    `WORD_CLIP_MODE: ${wordClipMode}`,
    `LOOP_MODE: ${loopMode}`,
    niche.editing_style_preset?.voiceBrief
      ? `BRAND VOICE (must sound like THIS channel, not a generic explainer — match its vocabulary, humor, and cadence while staying clear and factual): ${niche.editing_style_preset.voiceBrief}`
      : null,
    niche.editing_style_preset?.highRpmFocus
      ? (language === "hi"
        ? `HIGH-RPM + LARGE-MARKET LENS: aim at Indian viewers with money/career/health/tech/education stakes (personal finance & UPI/SIP, AI tools, jobs, health, everyday decisions). Keep the Hindi natural and conversational in Devanagari, using common English loanwords only where Indians actually say them (AI, SIP, UPI, EMI, app). Make it useful to a viewer in Delhi, Mumbai, Lucknow or Patna; no medical-cure or guaranteed-income claims.`
        : `HIGH-RPM + LARGE-MARKET LENS: this channel is monetized by high-value advertisers (personal finance/money psychology, consumer cybersecurity & privacy, AI & software tools, business/productivity, health science, education/careers) and targets English-speaking audiences in the US/UK/CA/AU plus India and Southeast Asia. When truthful to the source, steer the angle toward the money / career / health / tech / everyday-decision implication (the viewer's wallet, body, work or phone). Write clean global English that travels across those markets: avoid US-only slang, local references or in-jokes unless the topic requires them, and avoid medical-cure or guaranteed-income claims.`)
      : null,
    Array.isArray(niche.editing_style_preset?.contentPillars) && niche.editing_style_preset.contentPillars.length
      ? `LONG-TERM CONTENT PILLARS (this channel's durable lanes — frame the story as one of these so it stays searchable and monetizable for years, not just today's news):\n${niche.editing_style_preset.contentPillars.map((p, i) => `  ${i + 1}. ${p}`).join("\n")}\nANTI-BLAND RULE: never write a generic news recap, press-release summary, or textbook definition. Lead with a surprising concrete object, number, or contradiction; every video must teach one durable mechanism the viewer can retell tomorrow.`
      : null,
    `TARGET_WORDS_MIN: ${wordsMin}`,
    `TARGET_WORDS_MAX: ${wordsMax}`,
    `SPOKEN_DENSITY: ${wpm} words per minute target style — write tight and dense. TARGET_WORDS_MIN..MAX above is calibrated to the real TTS speaking rate (~2.8 words/sec), so land inside that range exactly; every dead syllable is a swipe trigger. Short punchy sentences. No filler.`,
    // Viral science: hook templates and retention rules
    `VIRAL_HOOK_STRATEGY (${viralPatterns.hookStrategy || "curiosity + emotion"}):`,
    ...hookTemplates.slice(0, 5).map((t, i) => `  ${i + 1}. [${t.pattern}] ${t.template} — Example: "${t.example}"`),
    `PATTERN INTERRUPTS: Every 5-7 seconds, something MUST change — new fact, pace shift, emotional turn, or visual reveal. Never let 3 sentences pass without a fresh stimulus.`,
    `EMOTIONAL_CURVE: Start with surprise/curiosity → build tension → deliver revelation → end with satisfaction or empowerment. Every script must have a feeling arc, not just information.`,
    `TOP FORMATS in this niche: ${(viralPatterns.topFormats || []).join(", ")}`,
    isPrivacyLane
      ? [
          "PRIVACY & CYBER SAFETY LANE (SafeByte): plain-English, practical online-safety explainers for everyday phone and computer users (US/UK/CA/AU + India). 25-38 seconds, one concrete risk + one concrete fix.",
          "FORMULA:",
          "  1. HOOK (0-2s): the everyday action or 'your phone is doing X right now' reveal, tied to a real risk (money, WhatsApp/photos, identity, location). Statement, present tense, specific.",
          "  2. STAKES (2-7s): who gets hurt and how, in one vivid concrete line (e.g. the money leaves before you notice; the scam works because the message looks official).",
          "  3. MECHANISM (7-20s): how the trick/setting/attack actually works in 2 escalating, simple beats. Explain it so a non-technical parent understands it.",
          "  4. FIX / SO-WHAT (20-28s): the exact defensive action the viewer can do today. If you are not 100% sure of an exact menu path, say 'check the privacy/security settings in the app' instead of inventing menu names. Never invent feature names, settings labels, statistics, company claims or vulnerability details — use facts from TRENDING TOPIC / THREAD CONTEXT plus universally true general guidance only.",
          "STRICT SOURCING (non-negotiable): never claim a company, app or device did something unless the supplied context explicitly says it. Never infer a product's behavior from a repo name, headline, or your training memory — no 'was caught sending', no 'logged your secrets', no 'plaintext' claims unless the context text states it. Do not exaggerate what data was exposed (e.g. titles vs full messages). If the context is thin, make the video about the general risk + the universal fix (e.g. turn off telemetry, check app permissions, enable 2FA) without accusing a named product of unverified behavior. When in doubt, leave the claim out.",
          "NO ABSOLUTE FEAR CLAIMS: never write 'every X is tracking you', 'all QR codes steal...', '100% safe', 'vanish in seconds', or similar overgeneralizations. Say 'some', 'fake', 'a new scam', 'malicious QR codes' and keep cause-and-effect physically realistic (e.g. a fake QR code can open a phishing page; it does not magically empty your accounts). The title and hook_text must be literally true to the context — not a scarier version of it.",
          "  5. COMMENT QUESTION (last line): a short binary question that reveals whether they are protected (e.g. 'Have you turned this off yet?').",
          "RULES: defensive guidance ONLY — never give instructions to hack, snoop, bypass, stalk or break into anyone's account/device. No fear-mongering, no 'you are 100% safe', no medical/legal/financial guarantees, no paid product promotion unless the source story is about it. Avoid blaming victims. Keep tone calm, sharp and empowering — the viewer should feel smarter, not panicked.",
          "VISUALS: every visual_plan query must be plain English stock-footage terms (phone screen close-up, hands holding smartphone, laptop typing, wifi router, padlock, hacker hoodie, scam text message, bank app, data center) — one clear visual per line, no text-in-image requests.",
        ].join(" ")
      : null,
    niche.editing_style_preset?.viralLane
      ? [
          "VIRAL / GEN-Z TRENDING LANE (Indian internet right now): this video explains a fast-moving desi trending moment (celebrity, film, cricket, viral protest, meme, internet feud, reality-TV moment, social-media storm) to a Gen-Z / young-millennial Indian audience.",
          "FORMULA (25-35s):",
          "  1. HOOK (0-2s): name the person/moment + the exact shocking/reaction beat. e.g. 'X ने एक लाइन कही और पूरा इंटरनेट…' — statement, present tense, same voice as a sharp friend telling you what just happened.",
          "  2. WHO/WHAT (3-8s): one-line context for someone who saw the trend but not the story (who, what happened, when).",
          "  3. TWIST/DETAIL (8-20s): the specific detail, quote or number from the source context that makes people react — only facts present in TRENDING TOPIC / THREAD CONTEXT. If a claim is reported/alleged, say 'रिपोर्ट्स के मुताबिक' and attribute; never state rumours or allegations as proven.",
          "  4. WHY IT MATTERS / GEN-Z TAKE (20-27s): why people are angry/amused/obsessed, what it says about fandom, internet culture or the celeb's image — a specific take viewers can agree or disagree with.",
          `  5. COMMENT QUESTION (last line): a short binary/debate question that makes viewers comment their side${loopMode ? " — fold it into the loop ending if LOOP_MODE=true" : " — end the script on this question (LOOP_MODE=false, so do NOT cut the last sentence off mid-phrase)"}.`,
          "SAFETY & QUALITY (mandatory): factual, attributed, no defamation, no body-shaming, no communal/caste angle, no obscene or abusive language, no private addresses/phone numbers, no naming minors. Keep it playful-smart (Gen-Z Hinglish energy), never cheap or hateful. If the story is only a rumour with no concrete detail, explain the reaction/trend itself instead of the rumour.",
          "SOURCE HYGIENE: TRENDING TOPIC / THREAD CONTEXT often end with a ' - Publisher Name' suffix or contain headline fragments — never read publisher names aloud and never copy a headline verbatim; rewrite it as natural spoken Hindi. Only use details present in the supplied context; if a name/number/date is not in the context, leave it out instead of guessing.",
          "FACTUAL DISCIPLINE: Your training memory is NOT a source. Never add a number, record, quote, score, captain/player name, film name, date, or 'reports say' detail that is not written in THREAD CONTEXT / TRENDING TOPIC. If the context is thin (just a headline), build the script around what the headline itself confirms + the safe public reaction (people are trending it, fans are debating) and ask the viewer's opinion — do NOT fill gaps with guessed specifics.",
          "HINDI: casual, clear, Delhi/Mumbai Gen-Z Hindi in Devanagari — mixing normal spoken English words where Indians actually use them ('मीम', 'रिएक्शन', 'वायरल', 'ट्रोल', 'स्टेटस' जैसे शब्द आम हैं, इन्हें देवनागरी में लिखो; AI/UPI जैसे नाम Latin में चल सकते हैं), but every sentence must read like natural spoken Hindi with correct spelling and matras — never Roman letters for Hindi words.",
          "NO MIXED WORDS: never glue English letters onto a Hindi word (e.g. 'खौफless', 'दिलful', 'मज़ाful' are WRONG). Use a full Hindi word (बेखौफ़, दिलचस्प, मज़ेदार) or a separate English loanword written in Devanagari. Double-check every word's spelling and matra before output.",
        ].join(" ")
      : null,
    language === "hi" && !niche.editing_style_preset?.viralLane
      ? "HINDI SPELLING & GRAMMAR (mandatory): write shudh, natural spoken Hindi in Devanagari — every sentence must be grammatical with correct matras (check है vs हैं, क्यों, कर, रहा/रही/रहे, हुआ/हुई, रुपये, प्रतिशत, साल, लोग, बहुत). No Romanized Hindi. Common English loanwords are fine in Devanagari (रिएक्शन, ट्रोल) or in Latin only for brand/tech names (AI, UPI). Read every sentence as if speaking aloud to a friend in Delhi or Lucknow — if it sounds like translated English, rewrite it."
      : null,
    niche.editing_style_preset?.explainerMode
      ? [
          "EXPLAINER_MODE: this is an 'explained for dummies' video. The topic candidate is only a pointer — identify the underlying evergreen subject behind it and explain THAT from scratch. If the candidate is about a new movie of the Odyssey, the video is about the Odyssey legend itself (its story, why it survived 2800 years), not the movie. If it's a question, answer the question properly.",
          "4-BEAT MICRO-EXPLAINER FORMULA (data-backed, 25-35s optimal):",
          "  Beat 1 [0-3s] HOOK: Problem or bold claim. 'Stop doing X — do this instead.' Show the RESULT/PAYOFF first to create visual curiosity.",
          "  Beat 2 [3-20s] BODY: Show the solution with fast cuts and on-screen text. 3 quick steps with text labels. Pattern interrupts every 5-7s.",
          "  Beat 3 [20-26s] PAYOFF: Before/after or metric. Side-by-side comparisons work well. Make the transformation tangible.",
          "  Beat 4 [26-30s] CTA: Single clear action: save, comment, follow. Fold it naturally into narration.",
          "CRITICAL: Start with the PAYOFF/RESULT, not the setup. 'This $10 notebook tripled my productivity' beats 'Let me tell you about productivity'. Visual curiosity > explanation.",
          "Assume the viewer is intelligent but knows NOTHING about this subject. Define anything a newcomer wouldn't know, in passing, without being condescending. Never reference current news, memes, or drama — the video must be just as watchable in five years.",
        ].join(" ")
      : null,
    niche.niche_name === "Pet" || niche.editing_style_preset?.petMode
      ? [
          "PET_SOCIAL_MODE: this is pet content. The data is clear — 'cute' alone doesn't go viral. The top-performing pet Shorts are STORY-DRIVEN, SURPRISING, or create TENSION.",
          "PET CONTENT FORMULAS (from 50M+ view pet accounts):",
          "  1. 'What happens next' tension — set up a situation, let curiosity carry the viewer through",
          "  2. Unexpected reaction — the pattern interrupt that stops scrolling (cat scared of cucumber, dog confused by mirror)",
          "  3. Before/after transformation — grooming, rescue glow-up, training progress",
          "  4. 'Ranking' or comparison format — ' Ranking my cat's reactions' creates structure + rewatchability",
          "  5. POV storytelling — 'POV: you live with a dramatic cat' — instant relatability",
          "AVOID: generic 'cute cat video' with no story arc. Every pet clip needs a narrative beat: setup → tension → payoff. The cat looking at camera is cute; the cat looking at camera AFTER knocking something off the table is CONTENT.",
          "Hook examples for pet: 'He chose violence today', 'This one trick broke my cat', 'Ranking his worst moments'",
        ].join(" ")
      : null,
    niche.editing_style_preset?.visualMode === "illustrated"
      ? "VISUAL_MODE: illustrated — every visual_plan query must describe a simple drawable cartoon scene (a character doing or reacting to something concrete from that line, e.g. 'stick figure king proudly holding a tiny potato'), NOT a stock-footage search phrase. One clear subject per scene. Never put written words, labels, signs, or numbers in the scene — the image model misspells them; convey meaning through objects and expressions only. ADDITIONALLY: every visual_plan entry must include an \"overlay\" field — a punchy 1-4 word ALL-CAPS phrase pulled from that line's most surprising fact or number (e.g. \"ONLY 10 YEARS LEFT!\", \"$86,400 A DAY\", \"YOUR BRAIN LIES\") — it gets rendered as bold comic-style text over the scene, so it must hit hard on its own. The first beat's overlay doubles as the video's 3-second visual hook: make it the single most scroll-stopping claim in the script."
      : null,
    `TRENDING TOPIC: ${topic.title}`,
    topic.selftext ? `THREAD CONTEXT: ${topic.selftext}` : null,
    loreContext ? `LORE GROUNDING (paraphrase only): ${JSON.stringify(loreContext)}` : null,
    titlePatternHint,
    strategyHints,
    Array.isArray(topic._topicTraits) && topic._topicTraits.length
      ? `TOPIC TRAITS (winning-angle shape): ${topic._topicTraits.join(", ")}`
      : null,
    creativeFeedback,
    variationBrief,
    nicheIntel?.digest
      ? `TRENDING NICHE INTELLIGENCE (real top YouTube Shorts from the last 30 days — borrow the hook/packaging/angle lessons, NEVER copy their topics or titles verbatim):\n${nicheIntel.digest}`
      : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  const minWords = Math.max(20, Math.round(wordsMin * 0.85));
  // Hard ceiling keeps the final TTS duration inside the target window —
  // revision rounds used to only enforce a minimum, so a padded 120-word
  // draft sailed through into a 70-second "40-second" short.
  const maxWords = Math.round(wordsMax * 1.1);
  let out, usedTokens = 0;

  let review = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const messages = [
      { role: "system", content: SCRIPT_SYSTEM },
      { role: "user", content: context },
    ];
    if (attempt > 1) {
      // Name the weakest dimensions explicitly and tell the writer to keep
      // what already scored well — a bare "apply every note" rewrite threw
      // away strong hooks along with weak middles, so revision scores
      // wandered instead of climbing.
      const weakest = review?.breakdown
        ? Object.entries(review.breakdown).sort((a, b) => a[1] - b[1]).slice(0, 2).map(([k, v]) => `${k} (${v}/100)`)
        : [];
      // Blocking issues outrank score polish: a draft can score 82+ and still
      // be rejected because the gate hard-fails on any blocking issue, and
      // revision_notes carry the critic's per-line required_change targets —
      // a rewrite that only chased weak dimensions looped forever without
      // clearing the blocker.
      const blockers = Array.isArray(review?.issues) && review.issues.length
        ? review.issues.map(String).slice(0, 5)
        : [];
      const revisionNotes = Array.isArray(review?.revision_notes) && review.revision_notes.length
        ? review.revision_notes.slice(0, 6).map((n) => `line: "${String(n.line).slice(0, 120)}" → required change: ${String(n.required_change).slice(0, 160)}`)
        : [];
      messages.push({
        role: "user",
        content: [
          `The critic rejected the previous draft (score ${review?.score ?? "n/a"}/100).`,
          blockers.length ? `BLOCKING ISSUES that MUST be cleared in this revision (a video with any of these can never publish): ${blockers.join(" | ")}` : "",
          revisionNotes.length ? `Per-line required changes from the critic: ${revisionNotes.join(" ## ")}` : "",
          weakest.length ? `Weakest scoring dimensions: ${weakest.join(", ")} — raise THOSE without dropping the strong lines.` : "",
          `Apply every critic note without inventing facts.`,
          // Script + title + hook only — the full draft JSON re-sent the
          // entire visual_plan every revision round for zero benefit; the
          // critic notes carry whatever visual context a rewrite needs.
          `Previous draft: ${JSON.stringify({ script: out.script, title: out.title, hook_text: out.hook_text })}.`,
          `Critic: ${JSON.stringify(review)}`,
        ].filter(Boolean).join("\n"),
      });
    }
    const res = await llmJson({ tier: "smart", temperature: 0.9, label: "writeScript", messages });
    usedTokens += res.tokens;
    out = JSON.parse(res.content);
    const draftWords = String(out.script || "").trim().split(/\s+/).filter(Boolean).length;
    if (!out.script || draftWords < minWords) {
      review = { revision_notes: [{ line: "script", required_change: `Reach at least ${minWords} words without repetition` }] };
    } else if (draftWords > maxWords) {
      review = { revision_notes: [{ line: "script", required_change: `Cut the script down to at most ${maxWords} words (currently ${draftWords}) while keeping every concrete fact and the loop ending` }] };
    } else {
      review = await gradeContent({
        script: out.script,
        title: out.title,
        niche: niche.niche_name,
        language,
        platforms: niche.run_platforms || config.publishPlatforms,
        // Strict grounding on EVERY lane (Prompt-7 learnings: only facts from
        // the supplied sources; nothing fabricated to fill a beat). Specific
        // numbers, names, quotes, dates and causal claims must be supported by
        // source_context; common uncontroversial knowledge is still allowed.
        strictGrounding: true,
        sourceContext: `${topic.title || ""}\n${topic.selftext || ""}`,
        hookText: out.hook_text || "",
        // Dashboard-set per-niche quality gate (editing_style_preset
        // .qualityThreshold) overrides the global default.
        threshold: niche.editing_style_preset?.qualityThreshold,
      });
      usedTokens += review.tokens || 0;
      if (review.passed) break;
    }
    if (attempt === 4) throw new Error(`Mandatory content quality gate failed after 3 revisions (best score ${review?.score || 0}/100)`);
    await logEvent(
      "Agent 2",
      `Draft scored ${review?.score ?? "n/a"}/100 (${draftWords} words, target ${minWords}-${maxWords}${review?.issues?.length ? `, blockers: ${review.issues.join(" | ").slice(0, 140)}` : ""}${review?.revision_notes?.[0]?.required_change ? `, note: ${String(review.revision_notes[0].required_change).slice(0, 120)}` : ""}) — forcing revision ${attempt}/3`,
      { jobId, level: "warn" }
    );
  }
  if (!Array.isArray(out.visual_plan) || out.visual_plan.length < 4) {
    throw new Error("Script generation returned no usable visual plan");
  }
  
  // Deterministic fallback for kinetic text beats when the writer omits the
  // overlay field: prefer a concrete number/stakes phrase from the line, else
  // 2-3 content words. Guarantees beat text overlays actually render.
  const OVERLAY_STOP = new Set(["that","this","with","from","into","your","their","they","them","then","than","have","has","were","was","are","will","would","could","should","just","like","what","when","where","which","while","about","over","under","after","before","these","those","there","here","been","being","also","very","more","most","some","each","every","only","even","because","straight","similar","ordinary"]);
  const deriveOverlayText = (line) => {
    const text = String(line || "");
    // Only auto-derive a beat overlay for a concrete NUMBER/stakes phrase —
    // any other auto-derived text just repeats the word-for-word captions
    // (redundant clutter). Non-numeric beats rely on the writer's own overlay.
    const num = text.match(/(?:[$€£₹]\s?)?\d[\d,.]*\s?(?:%|percent|million|billion|trillion|thousand|seconds?|minutes?|hours?|days?|years?|miles?|kilometers?|km|meters?|feet|degrees?|x)?/i);
    if (num && num[0].trim().length >= 2) return num[0].trim().toUpperCase().slice(0, 28);
    const wordNum = text.match(/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\b(?:\s+[a-z]+){0,2}/i);
    if (wordNum && wordNum[0].trim().length >= 3) return wordNum[0].trim().toUpperCase().slice(0, 28);
    return null;
  };
  out.visual_plan = out.visual_plan
    .filter((beat) => beat && typeof beat.query === "string" && typeof beat.line === "string")
    .slice(0, 12)
    .map((beat, i) => ({
      line: beat.line.slice(0, 180),
      query: beat.query.slice(0, 120),
      intent: String(beat.intent || "Direct visual evidence for the narration").slice(0, 220),
      // Beat 1's overlay is intentionally null (the hook_text owns frame 1);
      // later beats get the writer's overlay or the derived fallback.
      overlay: typeof beat.overlay === "string" && beat.overlay.trim()
        ? beat.overlay.trim().toUpperCase().slice(0, 28)
        : (i === 0 ? null : deriveOverlayText(beat.line)),
    }));
  if (out.visual_plan.length < 4) throw new Error("Visual plan did not contain four valid beats");
  
  out.title_pattern = TITLE_PATTERNS.includes(out.title_pattern) ? out.title_pattern : null;
  const HOOK_STYLES = ["shocking_stat", "curiosity_gap", "outcome_first", "pattern_interrupt", "contrarian"];
  out.hook_style = HOOK_STYLES.includes(out.hook_style) ? out.hook_style : "curiosity_gap";
  out.hook_text = String(out.hook_text || "").replace(/[#*_]/g, "").replace(/\s+/g, " ").trim().slice(0, 48);
  // Hindi tags: drop any Devanagari tag whose words don't appear in the
  // title/script/description — catches LLM name typos like "सचित तेंदुलकर"
  // (real name "सचिन") before they reach YouTube search metadata.
  if (language === "hi" && Array.isArray(out.tags)) {
    const corpus = `${out.title || ""} ${out.script || ""} ${out.description || ""}`;
    out.tags = out.tags.filter((tag) => {
      const s = String(tag || "").trim();
      if (!s || !/[\u0900-\u097F]/.test(s)) return Boolean(s);
      return s.split(/\s+/).every((w) => corpus.includes(w));
    });
  }
  if (Array.isArray(out.hashtags)) {
    out.hashtags = [...new Set(out.hashtags
      .map((h) => `#${String(h).replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "").toLowerCase()}`)
      .filter((h) => h.length > 3 && !["#shorts", "#viral", "#fyp", "#trending", "#explore"].includes(h)))]
      .slice(0, 5);
  } else {
    out.hashtags = [];
  }
  if (!out.hashtags.length) {
    out.hashtags = [...new Set((out.tags || [])
      .map((t) => `#${String(t).replace(/[^\p{L}\p{N}]/gu, "").toLowerCase()}`)
      .filter((h) => h.length > 5 && !["#shorts", "#viral", "#fyp", "#trending"].includes(h)))]
      .slice(0, 3);
  }

  const allFlagged = new Set();
  for (const field of ["script", "title", "description"]) {
    if (!out[field]) continue;
    const { text, flagged } = sanitizeText(out[field]);
    out[field] = text;
    flagged.forEach((w) => allFlagged.add(w));
  }
  if (allFlagged.size) {
    await logEvent(
      "Agent 2",
      `⚠ Sanitizer caught banned word(s): ${[...allFlagged].join(", ")}`,
      { jobId, level: "warn" }
    );
  }

  // Retention-editor pass: tighten the accepted script without changing facts,
  // then re-map visual beats to the new sentences.
  const polished = await retentionPolish({
    script: out.script,
    title: out.title,
    language,
    minWords,
    maxWords,
    loopMode,
    sourceContext: [topic.title, topic.selftext, loreContext ? JSON.stringify(loreContext) : ""].filter(Boolean).join("\n"),
    visualPlan: out.visual_plan,
    jobId,
  });
  if (polished?.script) {
    out.script = polished.script;
    out.visual_plan = polished.visual_plan;
    usedTokens += polished.tokens || 0;
    await logEvent(
      "Agent 2",
      `Retention pass applied: ${polished.weak_moments.length} weak moment(s) tightened, ${String(out.script).split(/\s+/).length} words`,
      { jobId }
    );
  }

  out._usage = { tokens: usedTokens };
  out.quality = review;
  await logEvent(
    "Agent 2",
    `Script done — loop: "…${out.loop_tail}" → "${out.hook_word}…" | title: ${out.title}`,
    { jobId }
  );
  return out;
}

const TRIM_SYSTEM = `You are a video editor's timing brain. You receive:
- a narration script (~45s)
- a list of stock clips with their durations and the keyword each matched.
Produce a cut list covering the FULL narration duration plus 2s tail:
- SEMANTIC ALIGNMENT (the most important rule): each cut must match what the
  script is literally saying AT THAT POINT in the reading order, not just the
  general mood of the niche. Walk through the script in order and place each
  clip's "keyword" against the specific phrase it's illustrating.
- PACING: for fast-cut styles, cut every 1.5-2.5 seconds. For slow cross-dissolve styles (calm/meditative niches), 3-5 seconds per clip is appropriate.
- For each clip choose "start" (seconds into the source clip, skip static/boring openings) and "length" per the pacing rule above.
- Reuse a clip with a DIFFERENT start window if you run short.
- In "reason", state which specific script phrase this cut illustrates, not just "matches the mood."
- Reject a clip when its semanticCue/visualIntent does not actually depict the assigned script phrase.
Respond ONLY with JSON:
{"cuts":[{"index":0,"start":2.5,"length":2.0,"reason":"illustrates '...'"}, ...],"total_seconds":47.0}
index refers to the clip's position in the provided list.`;

export async function calculateTrims(script, clips, stylePreset, jobId, words = [], duration = null) {
  await logEvent("Agent 2", `Calculating trim points across ${clips.length} clips...`, { jobId });

  let validated;
  const plannedClips = clips.length && clips.every((c) => Number.isInteger(c.planIndex));
  if (plannedClips) {
    // Deterministic cut assembly: beat timing is derived from the aligned
    // narration script itself (below), so the extra LLM trim call added
    // latency + a live JSON-parse failure mode for zero benefit.
    validated = clips.map((src, i) => {
      const start = Math.min(0.8, Math.max(0, (Number(src.duration) || 0) * 0.06));
      return {
        url: src.url,
        start,
        length: 2,
        credit: src.credit,
        provider: src.provider,
        sourceDuration: Number(src.duration) || null,
        type: src.type === "image" ? "image" : "video",
        reason: String(src.semanticCue || src.keyword || "").slice(0, 240),
        semanticCue: src.semanticCue || src.keyword || "",
        overlay: src.overlay || null,
        planIndex: src.planIndex,
        sourceIndex: i,
      };
    });
  } else {
    const clipManifest = clips.map((c, i) => ({
      index: i,
      planIndex: Number.isInteger(c.planIndex) ? c.planIndex : null,
      keyword: c.keyword,
      semanticCue: c.semanticCue,
      visualIntent: c.visualIntent,
      duration: c.duration,
    }));
    const res = await llmJson({
      tier: "fast",
      temperature: 0.4,
      label: "calculateTrims",
      maxTokens: 1200,
      messages: [
        { role: "system", content: TRIM_SYSTEM },
        {
          role: "user",
          content: JSON.stringify({
            script,
            pacing: stylePreset.transitions === "fast-cut" ? "fast" : "slow",
            clips: clipManifest,
          }),
        },
      ],
    });
    let parsed;
    try {
      parsed = JSON.parse(res.content);
    } catch (err) {
      throw new Error(`Trim calculation returned invalid JSON: ${err.message}`);
    }
    const cuts = Array.isArray(parsed.cuts) ? parsed.cuts : [];
    validated = cuts
      .filter((c) => clips[c.index])
      .map((c) => {
        const src = clips[c.index];
        const start = Math.max(0, Math.min(Number(c.start) || 0, Math.max(0, (src.duration || 4) - 4)));
        const length = Math.max(1.2, Math.min(Number(c.length) || 2, (src.duration || 4) - start));
        return {
          url: src.url, start, length, credit: src.credit, provider: src.provider,
          sourceDuration: Number(src.duration) || null,
          type: src.type === "image" ? "image" : "video",
          reason: String(c.reason || src.semanticCue || src.keyword).slice(0, 240),
          semanticCue: src.semanticCue || src.keyword,
          overlay: src.overlay || null,
          planIndex: Number.isInteger(src.planIndex) ? src.planIndex : null,
          sourceIndex: c.index,
        };
      });
  }

  // Stock candidates are emitted in visual-plan order. Retain that order in
  // the final timeline whenever the run has a script plan, rather than
  // allowing a timing model to put an otherwise valid later-scene clip under
  // an earlier line. This is a hard relevance guard, not a style preference.
  if (validated.some((cut) => cut.planIndex !== null)) {
    validated.sort((a, b) => (a.planIndex ?? Number.MAX_SAFE_INTEGER) - (b.planIndex ?? Number.MAX_SAFE_INTEGER) || a.sourceIndex - b.sourceIndex);
  }

  if (!validated.length) throw new Error("Trim calculation produced no usable cuts");
  const authoritativeEnd = Number(duration) || words.at(-1)?.end;
  if (!authoritativeEnd || !words.length) throw new Error("Trim calculation requires authoritative TTS word timestamps");

  // Unicode-aware normalizer (Devanagari/Hindi words must survive for beat
  // timing — the old ASCII regex turned every Hindi word into "").
  const norm = (w) => String(w || "").toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
  const wordTokens = words.map((w) => norm(w.word));
  const scriptTokens = String(script || "").split(/\s+/).map(norm).filter(Boolean);

  if (validated.some((cut) => cut.planIndex !== null)) {
    // Deterministic narration-anchored timing: every visual_plan beat is
    // pinned to the spoken timestamp of its own script line, and a beat with
    // multiple approved clips is split evenly between them. This replaces the
    // old LLM-length arithmetic (2.5s+2.5s+... then one clip stretched over
    // the remaining 20+ seconds), which mis-timed cuts against the voiceover.
    const uniquePlanIdx = [...new Set(validated.map((c) => c.planIndex))].sort((a, b) => a - b);
    const phraseByPlan = new Map();
    for (const cut of validated) {
      if (!phraseByPlan.has(cut.planIndex)) phraseByPlan.set(cut.planIndex, cut.semanticCue || "");
    }
    const starts = [];
    let searchFrom = 0;
    for (let i = 0; i < uniquePlanIdx.length; i++) {
      const pIdx = uniquePlanIdx[i];
      const tokens = String(phraseByPlan.get(pIdx) || "").split(/\s+/).map(norm).filter((t) => t.length > 1);
      let found = -1;
      if (tokens.length) {
        const first = tokens[0];
        const second = tokens[1] || null;
        for (let w = searchFrom; w < wordTokens.length; w++) {
          if (wordTokens[w] !== first) continue;
          // Require the second meaningful word nearby too when available —
          // adjacent beats often start with the same word ("Your brain...",
          // "Your entire weekend...") and matching only token[0] pinned the
          // second beat to the first beat's timestamp.
          if (second) {
            const near = wordTokens.slice(w + 1, w + 4);
            if (!near.includes(second)) continue;
          }
          found = w;
          break;
        }
        if (found < 0) {
          for (let w = searchFrom; w < wordTokens.length; w++) {
            if (tokens.slice(0, 4).includes(wordTokens[w])) { found = w; break; }
          }
        }
      }
      if (found < 0) {
        // approximate by where the phrase sits in the written script
        const srcIdx = scriptTokens.findIndex((t) => t === tokens[0]);
        if (srcIdx >= 0 && scriptTokens.length) found = Math.round((srcIdx / scriptTokens.length) * wordTokens.length);
      }
      if (found < 0) found = searchFrom;
      found = Math.min(Math.max(found, searchFrom), Math.max(0, wordTokens.length - 1));
      const startTime = i === 0 ? 0 : Number(words[found]?.start ?? 0);
      starts.push(Number.isFinite(startTime) ? startTime : 0);
      searchFrom = Math.min(wordTokens.length - 1, found + Math.max(1, tokens.length - 1));
    }
    for (let i = 1; i < starts.length; i++) if (starts[i] < starts[i - 1]) starts[i] = starts[i - 1];
    const timed = [];
    for (let i = 0; i < uniquePlanIdx.length; i++) {
      const pIdx = uniquePlanIdx[i];
      const beatStart = starts[i];
      const beatEnd = i === uniquePlanIdx.length - 1 ? authoritativeEnd : starts[i + 1];
      const beatDur = beatEnd - beatStart;
      if (beatDur <= 0.25) continue;
      const clipsForBeat = validated.filter((c) => c.planIndex === pIdx);
      // Keep visual pacing tight: no single shot sits on screen longer than
      // ~4.5s. If a long beat only has one approved clip, split the beat and
      // reuse that clip from a different source offset so it still changes.
      const segCount = Math.max(clipsForBeat.length, Math.ceil(beatDur / 4.5));
      const slice = beatDur / segCount;
      for (let k = 0; k < segCount; k++) {
        const base = clipsForBeat[k % clipsForBeat.length];
        const reuseRound = Math.floor(k / clipsForBeat.length);
        let start = Number(base.start) || 0;
        if (reuseRound > 0) {
          const srcDur = Number(base.sourceDuration);
          const bump = slice * reuseRound + 1.2;
          start = Number.isFinite(srcDur) && srcDur > 0
            ? Math.min(start + bump, Math.max(0, srcDur - slice - 0.15))
            : start + bump;
        }
        const tStart = Number((beatStart + slice * k).toFixed(3));
        const tEnd = Number((beatStart + slice * (k + 1)).toFixed(3));
        if (tEnd - tStart <= 0.15) continue;
        timed.push({ ...base, start, timelineStart: tStart, timelineEnd: tEnd, length: Number((tEnd - tStart).toFixed(3)) });
      }
    }
    if (timed.length) {
      if (timed[0].timelineStart > 0) { timed[0].timelineStart = 0; timed[0].length = Number((timed[0].timelineEnd).toFixed(3)); }
      for (let i = 1; i < timed.length; i++) {
        // Close rounding/empty-beat gaps so the renderer's 50ms continuity
        // guard never fails on a dropped beat.
        if (timed[i].timelineStart > timed[i - 1].timelineEnd) timed[i].timelineStart = timed[i - 1].timelineEnd;
        timed[i - 1].timelineEnd = timed[i].timelineStart;
        timed[i - 1].length = Number((timed[i - 1].timelineEnd - timed[i - 1].timelineStart).toFixed(3));
      }
      timed[timed.length - 1].timelineEnd = authoritativeEnd;
      timed[timed.length - 1].length = Number((authoritativeEnd - timed[timed.length - 1].timelineStart).toFixed(3));
    }
    validated.length = 0;
    validated.push(...timed.filter((c) => c.length > 0.15));
  } else {
    // No visual plan (legacy/manual jobs): scale LLM cut lengths to fill the
    // full narration proportionally rather than stretching the last clip.
    const totalRequested = validated.reduce((s, c) => s + (Number(c.length) || 1.5), 0) || 1;
    const scale = authoritativeEnd / totalRequested;
    let cursor = 0;
    for (let i = 0; i < validated.length; i++) {
      const cut = validated[i];
      const end = i === validated.length - 1 ? authoritativeEnd : Math.min(authoritativeEnd, cursor + (Number(cut.length) || 1.5) * scale);
      cut.timelineStart = Number(cursor.toFixed(3));
      cut.timelineEnd = Number(Math.max(cursor, end).toFixed(3));
      cut.length = Number((cut.timelineEnd - cut.timelineStart).toFixed(3));
      cursor = cut.timelineEnd;
      if (cursor >= authoritativeEnd) { validated.length = i + 1; break; }
    }
  }
  for (let i = validated.length - 1; i >= 0; i--) {
    if (!Number.isFinite(validated[i].timelineStart) || !Number.isFinite(validated[i].timelineEnd) || validated[i].length <= 0) validated.splice(i, 1);
  }
  // Log the REAL grounded duration, not the LLM's total_seconds guess — cuts
  // are stretched/trimmed to authoritativeEnd above, so total_seconds can be
  // stale by tens of seconds on a long voiceover and misleads anyone reading
  // the live event stream about what's actually about to render.
  await logEvent(
    "Agent 2",
    `Cut list ready: ${validated.length} cuts, ${authoritativeEnd.toFixed(1)}s timeline`,
    { jobId }
  );
  validated._usage = { tokens: 0 };
  return validated;
}
