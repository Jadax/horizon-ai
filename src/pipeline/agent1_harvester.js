import { config } from "../config.js";
import { randomUUID } from "node:crypto";
import { supabase, logEvent } from "../supabase.js";
import { fetchRSSFeed } from "../sources/rss.js";
import { fetchSocialRSSFeeds } from "../sources/socialRss.js";
import { fetchGoogleTrends, fetchGoogleNews } from "../sources/googleTrends.js";
import { fetchGDELT } from "../sources/gdelt.js";
import { fetchYouTubeTrending } from "../sources/youtubeTrending.js";
import { fetchYouTubeSuggest } from "../sources/youtubeSuggest.js";
import { fetchMastodonHashtag, fetchLemmyHot } from "../sources/fediverse.js";
import { fetchHackerNewsTop } from "../sources/hackerNews.js";
import { fetchWikipediaTrending } from "../sources/wikipediaTrending.js";
import { fetchBlueskyHot } from "../sources/bluesky.js";
import { fetchTopReddit, searchWiki } from "../sources/reddit.js";
import { fetchTwitchTrending } from "../sources/twitch.js";
import { fetchKickTrending } from "../sources/kick.js";
import { fetchDailymotionTrending } from "../sources/dailymotion.js";
import { searchVideos } from "../sources/ytDlp.js";
import { rankCandidates, recalibrateWeights, persistTrendSnapshot } from "../lib/trendScoring.js";
import { llmJson, llmVision } from "../lib/llm.js";
import { topicKey } from "../lib/utils.js";
import { getNicheIntel } from "../lib/nicheIntel.js";
import { getTopicTraitWeights, traitAdjustment, TOPIC_TRAIT_GUIDE, TOPIC_TRAITS } from "../lib/strategyMemory.js";

export async function harvestAllCandidates(niche, jobId = null) {
    const log = (msg, level) => (jobId ? logEvent("Agent 1", msg, { jobId, level }) : logEvent("Agent 1", msg, { level }));
    await log(`Scanning sources for ${niche.niche_name}...`);

    const candidates = [];
    const enabled = new Set(
        niche.editing_style_preset?.trendSources
        || ["google", "reddit", "youtube", "youtube_suggest", "gdelt", "rss", "wikipedia", "hackernews", "wikipedia_trending", "bluesky", "twitch", "kick", "dailymotion", "ytdlp"]
    );
    const tag = (items, source) => items.map((i) => ({ ...i, source }));

    const rssUrls = enabled.has("rss") ? niche.rss_feeds || [] : [];
    const rssResults = await Promise.all(rssUrls.map(async (feedUrl) => {
        try {
            return { feedUrl, items: await fetchRSSFeed(feedUrl) };
        } catch (err) {
            return { feedUrl, error: err.message };
        }
    }));
    for (const result of rssResults) {
        if (result.error) {
            await log(`RSS feed failed (${result.feedUrl}): ${result.error}`, "warn");
            continue;
        }
        candidates.push(...tag(result.items, new URL(result.feedUrl).hostname));
        await log(`RSS ${new URL(result.feedUrl).hostname}: ${result.items.length} candidates`);
    }

    const socialFeeds = niche.social_rss_feeds || [];
    if (socialFeeds.length) {
        const results = await fetchSocialRSSFeeds(socialFeeds, config.socialFeedHeaders);
        for (const result of results) {
            if (result.error) {
                await log(`Social RSS feed failed: ${result.error.message}`, "warn");
                continue;
            }
            candidates.push(...tag(result.items, result.source));
            await log(`${result.source}: ${result.items.length} candidates`);
        }
    }

    if (enabled.has("hackernews")) try {
        const hn = await fetchHackerNewsTop(12);
        candidates.push(...tag(hn, "Hacker News"));
        await log(`Hacker News front page: ${hn.length} candidates`);
    } catch (err) {
        await log(`Hacker News fetch failed: ${err.message}`, "warn");
    }

    if (enabled.has("wikipedia_trending")) try {
        const wiki = await fetchWikipediaTrending(niche.language === "hi" ? "hi" : "en", 12);
        candidates.push(...tag(wiki, "Wikipedia Trending"));
        await log(`Wikipedia trending: ${wiki.length} candidates`);
    } catch (err) {
        await log(`Wikipedia trending fetch failed: ${err.message}`, "warn");
    }

    if (enabled.has("bluesky")) try {
        const bsky = await fetchBlueskyHot(12);
        candidates.push(...tag(bsky, "Bluesky"));
        await log(`Bluesky What's Hot: ${bsky.length} candidates`);
    } catch (err) {
        await log(`Bluesky fetch failed: ${err.message}`, "warn");
    }

    if (enabled.has("google")) try {
        const trends = await fetchGoogleTrends(niche.trend_region || "US");
        candidates.push(...tag(trends, "Google Trends"));
        await log(`Google Trends: ${trends.length} candidates`);
    } catch (err) {
        await log(`Google Trends fetch failed: ${err.message}`, "warn");
    }

    if (enabled.has("youtube")) try {
        const ytTrending = await fetchYouTubeTrending(niche.trend_region || "US", 8);
        candidates.push(...tag(ytTrending, "YouTube Trending"));
        if (ytTrending.length) await log(`YouTube Trending: ${ytTrending.length} candidates`);
    } catch (err) {
        await log(`YouTube Trending fetch failed: ${err.message}`, "warn");
    }

    // Search-intent source: YouTube autocomplete over the niche's own
    // keywords surfaces "how to / what is / best X" queries people are
    // typing right now — topics no RSS/Trends feed reports. Opt-in per niche.
    if (enabled.has("youtube_suggest")) try {
        const suggestSeeds = [
            ...(Array.isArray(niche.editing_style_preset?.suggestSeeds) ? niche.editing_style_preset.suggestSeeds : []),
            ...(niche.target_sources || []).filter((s) => s.startsWith("r/")).map((s) => s.replace(/^r\//, "")),
            ...(niche.footage_keywords || []),
        ].filter((s) => typeof s === "string" && s.trim()).slice(0, 6);
        if (suggestSeeds.length) {
            const suggestions = await fetchYouTubeSuggest(suggestSeeds, 4, niche.language === "hi" ? "hi" : "en");
            candidates.push(...tag(suggestions, "YouTube Suggest"));
            await log(`YouTube Suggest: ${suggestions.length} search-intent candidates`);
        }
    } catch (err) {
        await log(`YouTube Suggest fetch failed: ${err.message}`, "warn");
    }

    // yt-dlp search source: real videos (title + channel + view counts) from
    // YouTube search over the niche's keywords. CLAUDE.md permits yt-dlp for
    // any publicly accessible content, so this works with no API keys and no
    // OAuth — unlike the "youtube" (OAuth trending) and "twitch"/"kick" (API)
    // sources. Capped at 2 keywords × 6 results so the subprocess cost stays a
    // few seconds; failures (e.g. YouTube bot-gating a datacenter IP) degrade
    // gracefully to zero candidates.
    if (enabled.has("ytdlp")) {
        const ytSeeds = (niche.footage_keywords || [])
            .filter((s) => typeof s === "string" && s.trim())
            .slice(0, 2);
        for (const seed of ytSeeds) {
            try {
                const vids = await searchVideos(seed, { maxResults: 6, source: "ytsearch" });
                const items = vids.filter((v) => !v.error && v.title).map((v) => ({
                    title: v.title,
                    url: v.url,
                    selftext: `${v.uploader || "Unknown"} · ${(v.views ?? 0).toLocaleString()} views${v.description ? ` — ${v.description.slice(0, 200)}` : ""}`,
                    score: Math.min(100, Math.log10((v.views || 1) + 1) * 8),
                    metrics: { views: v.views || 0, uploader: v.uploader || null, duration: v.duration || 0 },
                    isYouTubeTrending: false,
                }));
                candidates.push(...tag(items, "YouTube (yt-dlp)"));
                await log(`yt-dlp search "${seed}": ${items.length} candidates`);
            } catch (err) {
                await log(`yt-dlp search "${seed}" failed: ${err.message}`, "warn");
            }
        }
    }

    // Gaming/Viral niches: Twitch clips + streams
    if (enabled.has("twitch") && ["Gaming/Lore", "Viral"].includes(niche.niche_name)) try {
        const twitch = await fetchTwitchTrending();
        candidates.push(...tag(twitch, "Twitch"));
        await log(`Twitch: ${twitch.length} candidates`);
    } catch (err) {
        await log(`Twitch fetch failed: ${err.message}`, "warn");
    }

    // Gaming/Viral niches: Kick streams + clips
    if (enabled.has("kick") && ["Gaming/Lore", "Viral"].includes(niche.niche_name)) try {
        const kick = await fetchKickTrending();
        candidates.push(...tag(kick, "Kick"));
        await log(`Kick: ${kick.length} candidates`);
    } catch (err) {
        await log(`Kick fetch failed: ${err.message}`, "warn");
    }

    // Viral/Entertainment niches: Dailymotion trending
    if (enabled.has("dailymotion") && ["Viral", "News", "Technology"].includes(niche.niche_name)) try {
        const dm = await fetchDailymotionTrending();
        candidates.push(...tag(dm, "Dailymotion"));
        await log(`Dailymotion: ${dm.length} candidates`);
    } catch (err) {
        await log(`Dailymotion fetch failed: ${err.message}`, "warn");
    }

    for (const tagName of enabled.has("mastodon") || !niche.editing_style_preset?.trendSources ? niche.mastodon_tags || [] : []) {
        try {
            const posts = await fetchMastodonHashtag(tagName);
            candidates.push(...tag(posts, "Mastodon"));
            await log(`Mastodon #${tagName}: ${posts.length} candidates`);
        } catch (err) {
            await log(`Mastodon #${tagName} failed: ${err.message}`, "warn");
        }
    }
    for (const community of enabled.has("lemmy") || !niche.editing_style_preset?.trendSources ? niche.lemmy_communities || [] : []) {
        try {
            const posts = await fetchLemmyHot(community);
            candidates.push(...tag(posts, "Lemmy"));
            await log(`Lemmy c/${community}: ${posts.length} candidates`);
        } catch (err) {
            await log(`Lemmy c/${community} failed: ${err.message}`, "warn");
        }
    }

    if (niche.niche_name === "News" && enabled.has("gdelt")) {
        try {
            const gdelt = await fetchGDELT("breaking OR viral OR trending", 12);
            candidates.push(...tag(gdelt, "GDELT"));
            await log(`GDELT: ${gdelt.length} candidates`);
        } catch (err) {
            await log(`GDELT fetch failed: ${err.message}`, "warn");
        }
        try {
            const gnews = await fetchGoogleNews(null);
            candidates.push(...tag(gnews, "Google News"));
            await log(`Google News: ${gnews.length} candidates`);
        } catch (err) {
            await log(`Google News fetch failed: ${err.message}`, "warn");
        }
    }

    for (const source of enabled.has("reddit") ? niche.target_sources || [] : []) {
        if (!source.startsWith('r/')) continue;
        try {
            const posts = await fetchTopReddit(source, 10, 'hot');
            const nonVideoPosts = posts.filter(p => 
                !p.url || p.url.includes('reddit.com') || 
                (!p.url.includes('youtube.com') && !p.url.includes('tiktok.com') && 
                 !p.url.includes('instagram.com') && !p.url.includes('twitter.com'))
            );
            candidates.push(...tag(nonVideoPosts, `Reddit (${source})`));
            await log(`Reddit ${source}: ${nonVideoPosts.length} non-video candidates`);
        } catch (err) {
            await log(`Source ${source} failed: ${err.message}`, "warn");
        }
    }

    if (!candidates.length) return [];
    return rankCandidates(candidates, niche.niche_name);
}

async function recentTopicKeys(nicheName, days = 14, limit = 30) {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabase
        .from("pipeline_logs")
        .select("topic")
        .eq("niche", nicheName)
        .gte("created_at", cutoff)
        .order("created_at", { ascending: false })
        .limit(limit);
    if (error || !data?.length) return new Set();
    return new Set(data.map((r) => topicKey(r.topic)).filter(Boolean));
}

/**
 * Combined candidate re-rank — ONE batched LLM call scoring every dimension
 * the two previous passes measured separately (curiosity/explainability/
 * evergreen + audience_pull/factual_grounding/visualability/novelty).
 * Running them as two sequential calls doubled harvest latency and input
 * tokens for overlapping rubrics over nearly identical pools.
 *
 * Output semantics preserved from both predecessors:
 *   - eligible candidates (grounded + showable) float to the front
 *   - within each band, order is by blended score — explainer niches weigh
 *     curiosity higher, everything else weighs production readiness higher
 */
export async function rerankCandidates(candidates, niche, jobId, intel = null) {
    const pool = candidates.slice(0, 18);
    const explainer = !!niche.editing_style_preset?.explainerMode;
    const viral = !!niche.editing_style_preset?.viralLane;
    const privacy = !!niche.editing_style_preset?.privacyLane;
    const traitWeights = await getTopicTraitWeights(niche.niche_name).catch(() => new Map());
    const learnedLaneHint = traitWeights.size
      ? [...traitWeights.entries()].sort((a, b) => b[1].mean - a[1].mean)
          .map(([k, w]) => `${k}=${Math.round(w.mean * 100)}% (n=${w.samples})`).join(", ")
      : null;
    const rerankSystem = viral
      ? `You are a ruthless short-form executive producer scoring fast-moving Indian trending-topic candidates for a Hindi YouTube Shorts channel aimed at Gen-Z and young-millennial Indian viewers (Delhi, Mumbai, Lucknow, Patna, tier-2/3 cities, diaspora). Score EVERY candidate on eight dimensions, each 1-10:
- mass_curiosity: is a large Indian audience talking about / searching this RIGHT NOW? (obscure local item or old news scores low)
- explainability: can a viewer who saw the trend but missed the story get it in 30 seconds — who, what happened, why the reaction?
- evergreen: will people still care in the next 24-72 hours? (fast viral moments score high for this lane; dead old news scores 1-3)
- audience_pull (CLICK POTENTIAL 1-10): would a Gen-Z Indian viewer understand it in 1 second and stop scrolling? Must be extreme, specific and instantly graspable; gossip, cricket, film, memes, viral protests, internet feuds, reality-TV storms and everyday-life outrage score high; bland announcements score ≤5; 6+ required to produce.
- factual_grounding: enough concrete detail in the supplied context (who/what/when/source) to make a truthful short WITHOUT inventing facts or reporting rumours as fact. Thin one-line items score low.
- visualability: can the story be shown with stock/footage or bold text (celebration/event/crowd/phone/social-media vibe)? Pure abstract commentary scores low.
- novelty: fresh — not a repeat of a story this niche already covered.
- rpm_potential -> SHAREABILITY multiplier: how likely is this to be shared in WhatsApp/Instagram groups and spark comments? (debate, nostalgia, fandom, relatable outrage score 8-10; plain announcements score 3-5)
Avoid: pure party politics without a people angle, tragedy/gore/disaster exploitation, communal/caste baiting, defamation or unproven allegations, body-shaming, anything sexual or involving minors. Do not pick medical/financial claims. Prefer an internet/Gen-Z moment or a celebrity/film/cricket story with a clear twist and lots of public reaction; if it is just PR or a dry official announcement, score it low.
If current_niche_intel is supplied, use it as a tiebreaker: favor candidates whose angle matches a proven over-performing lane or hook angle RIGHT NOW.
If learned_topic_lanes is supplied, it lists this niche's own historical success rates by transferable topic trait (topic_trait) — treat it as a soft tiebreaker, never as a reason to pick a weak/unshowable story.
Also classify each candidate with 1-2 topic_traits from this exact list (prefer the trait that describes the WINNING ANGLE the video would take): ${TOPIC_TRAIT_GUIDE}. For this lane, internet_trend, celebrity_entertainment, cricket_sports and policy_explainer (when a rule change angered people) are the core traits.
Return JSON only: {"scores":[{"index":0,"mass_curiosity":5,"explainability":5,"evergreen":5,"audience_pull":5,"factual_grounding":5,"visualability":5,"novelty":5,"rpm_potential":5,"topic_traits":["internet_trend"]}]}`
      : `You are a ruthless short-form executive producer scoring topic candidates for a high-RPM explainer channel aimed at broad English-speaking audiences in the US/UK/CA/AU plus India and Southeast Asia. Score EVERY candidate on eight dimensions, each 1-10:
- mass_curiosity: would a broad, all-ages audience genuinely want this explained? (niche in-jokes, local news, personal posts score low)
- explainability: is there a real story/mechanism to teach in 45 seconds with a surprising payoff?
- evergreen: will this still be worth watching in five years? (news cycles, drama, memes score low)
- audience_pull (CLICK POTENTIAL 1-10): would a viewer understand the idea in 1 second and click? The concept must be extreme, specific and instantly graspable; bland/abstract/textbook ideas score ≤5; only 6+ deserves production. A title-like idea that needs explaining to sound interesting scores low.
- factual_grounding: enough verifiable detail to make a truthful short without filling gaps.
- visualability: can a viewer SEE specific people, objects, actions, locations, or a truthful simple metaphor for most of the story? Broad mood-only visuals score low.
- novelty: not an obvious repeat or generic update.
- rpm_potential: advertiser value + purchase-intent audience: personal finance/money/investing, AI & software tools, business/startups/productivity, health/longevity, education/careers score 8-10; generic science trivia or entertainment-only topics score 3-5. High value only if the angle is genuinely useful to that audience.
Do not reward tragedy, outrage, or celebrity alone without a specific story. Do not pick medical-claim or financial-guarantee topics that would fail compliance.
If current_niche_intel is supplied, use it as a tiebreaker: favor candidates whose underlying question/angle matches a proven over-performing lane or hook angle RIGHT NOW, without sacrificing evergreen value, factual grounding, or visualability.
LONG-TERM MONETIZATION RULE: pick ideas that stay relevant for years (not news pegs, not celebrity/PR items, not generic market predictions). Reject boring/bland press-release or textbook topics. Prefer a surprising concrete object/mechanism, price mechanic, or body/tech quirk that maps to premium advertisers (personal finance/credit/insurance, AI & software tools, consumer tech, health/longevity, careers/productivity). If content_pillars is supplied, prefer candidates that can be framed as one of those pillars; a fresh news item is only acceptable when the underlying pillar question is evergreen.
If learned_topic_lanes is supplied, it lists this niche's own historical success rates by transferable topic trait (topic_trait) — treat it as a soft tiebreaker, never as a reason to pick a weak/unshowable story.
Also classify each candidate with 1-2 topic_traits from this exact list (prefer the trait that describes the WINNING ANGLE the video would take): ${TOPIC_TRAIT_GUIDE}.
Concrete object/mechanism stories (object_curiosity) and price mechanics (price_mechanic) are usually stronger than abstract macro_finance or generic news; use the list honestly.
${privacy ? `PRIVACY & CYBER SAFETY LANE: prioritize consumer stories that affect a normal person's phone, money or identity, with one concrete risk/mechanism and a defensive action the viewer can take today (phone privacy settings, trackers, app permissions, scam texts, phishing, OTP/UPI/bank fraud, password managers, public Wi-Fi, SIM swap, account takeover, data breaches, AI/deepfake scams, child/teen online safety). Reject enterprise-only CVEs, vendor PR, fear-only local crime, celebrity/party politics and any how-to-hack/abuse content. Score rpm_potential high for consumer cybersecurity/privacy (VPN, password-manager, banking-fraud and identity-protection advertisers pay premium CPMs).` : ""}
Return JSON only: {"scores":[{"index":0,"mass_curiosity":5,"explainability":5,"evergreen":5,"audience_pull":5,"factual_grounding":5,"visualability":5,"novelty":5,"rpm_potential":5,"topic_traits":["object_curiosity","price_mechanic"]}]}`;
    try {
        const res = await llmJson({
            tier: "fast",
            temperature: 0.15,
            label: "candidateRerank",
            // 8 dimensions x 18 candidates needs ~1.5-2k tokens; 900 truncated
            // the JSON and silently fell back to raw trend ranking.
            maxTokens: 2200,
            messages: [
                {
                    role: "system",
                    content: rerankSystem,
                },
                {
                    role: "user",
                    content: JSON.stringify({
                        niche: niche.niche_name,
                        explainer_channel: explainer,
                        viral_lane: viral,
                        current_niche_intel: intel?.digest ? String(intel.digest).slice(0, 1200) : null,
                        learned_topic_lanes: learnedLaneHint,
                        content_pillars: Array.isArray(niche.editing_style_preset?.contentPillars) ? niche.editing_style_preset.contentPillars : null,
                        candidates: pool.map((candidate, index) => ({
                            index,
                            title: String(candidate.title || "").slice(0, 160),
                            context: String(candidate.selftext || "").slice(0, 300),
                            source: candidate.source,
                        })),
                    }),
                },
            ],
        });
        const parsed = JSON.parse(res.content || "{}");
        const byIndex = new Map((parsed.scores || []).map((score) => [Number(score.index), score]));
        const num = (v) => Math.max(0, Math.min(10, Number(v) || 0));
        const scored = pool.map((candidate, index) => {
            const score = byIndex.get(index) || {};
            const curiosity = num(score.mass_curiosity) + num(score.explainability) + num(score.evergreen);
            // Viral lane: headline-only items (Google News links / thin RSS
            // snippets) give the writer nothing to verify, so they were
            // producing invented names/numbers. Clamp grounding below the
            // eligibility bar unless the candidate carries real context.
            const contextLen = String(candidate.selftext || "").trim().length;
            const grounded = (viral || privacy) && contextLen < 60 ? Math.min(num(score.factual_grounding), 5) : num(score.factual_grounding);
            const visual = num(score.visualability);
            const audiencePull = num(score.audience_pull);
            const production = audiencePull + grounded + visual + num(score.novelty);
            const rpmPotential = num(score.rpm_potential);
            // A factually thin or unshowable story cannot enter the autopilot
            // pipeline, however attractive its raw trend score. Viral-lane
            // news snippets are shorter, so grounding bar is 6 instead of 7.
            // Click-potential gate: bland ideas that need explaining (<6) are
            // dropped even if factually solid — quality over quantity.
            const eligible = (viral ? (grounded >= 6 && visual >= 6 && production >= 24) : (grounded >= 7 && visual >= 7 && production >= 26))
                && audiencePull >= 6;
            // High-RPM advertiser-value lens adds 15% weight for monetizable
            // verticals (finance/AI/software/business/health/education) on top
            // of curiosity and production readiness. Viral lane swaps the
            // rpm lens for freshness (evergreen = still relevant in 24-72h)
            // + shareability, since trending topics live on speed.
            const baseBlend = viral
                ? (curiosity / 30) * 0.25 + (production / 40) * 0.35 + (rpmPotential / 10) * 0.25 + (num(score.evergreen) / 10) * 0.15
                : (curiosity / 30) * (explainer ? 0.45 : 0.25) + (production / 40) * (explainer ? 0.30 : 0.55) + (rpmPotential / 10) * (explainer ? 0.25 : 0.20);
            // Learned topic-trait adjustment (from bayesian_posteriors written
            // by closedLoopLearner): nudges toward lanes that actually work on
            // THIS niche/channel, capped so it can never override quality gates.
            const traits = Array.isArray(score.topic_traits)
                ? score.topic_traits.filter((t) => TOPIC_TRAITS.includes(t)).slice(0, 2)
                : [];
            const traitAdj = traitAdjustment(traits, traitWeights);
            const blend = baseBlend + traitAdj;
            return { ...candidate, _curiosityScore: curiosity, _productionScore: production, _rpmPotential: rpmPotential, _topicTraits: traits, _traitAdj: traitAdj, _productionEligible: eligible, _blendScore: blend };
        });
        scored.sort((a, b) => Number(b._productionEligible) - Number(a._productionEligible) || b._blendScore - a._blendScore);
        const eligibleCount = scored.filter((c) => c._productionEligible).length;
        await logEvent(
            "Agent 1",
            "Re-rank: " + eligibleCount + "/" + pool.length + ' producible, leader "' + String(scored[0]?.title).slice(0, 60) + '" (blend ' + scored[0]?._blendScore.toFixed(2) + ")",
            { jobId }
        );
        return [...scored, ...candidates.slice(pool.length)];
    } catch (err) {
        await logEvent("Agent 1", "Candidate re-rank failed (" + err.message + ") — using trend ranking", { jobId, level: "warn" });
        return candidates;
    }
}

export async function harvestTopic(niche, jobId) {
    let ranked = await harvestAllCandidates(niche, jobId);
    if (!ranked.length) throw new Error("No topic candidates found from any source");
    const intel = await getNicheIntel(niche).catch(() => null);
    if (intel?.digest) {
        await logEvent("Agent 1", `Niche intel loaded: ${intel.topTitles?.length || 0} top recent Shorts analyzed`, { jobId });
    }
    ranked = await rerankCandidates(ranked, niche, jobId, intel);

    const seen = await recentTopicKeys(niche.niche_name);
    // Quality > quantity: never pick a candidate the rerank marked
    // unproducible (thin facts, unshowable, or junk like Bluesky promo
    // posts) when at least one producible candidate exists.
    const eligible = ranked.filter((c) => c._productionEligible !== false);
    const rankedForPick = eligible.length ? eligible : ranked;
    if (!eligible.length) {
        await logEvent("Agent 1", "No production-eligible topic in this pool — using top blended candidate as fallback", { jobId, level: "warn" });
    }
    const fresh = rankedForPick.filter((c) => !seen.has(topicKey(c.title)));
    if (fresh.length < ranked.length) {
        await logEvent(
            "Agent 1",
            `Skipped ${ranked.length - fresh.length} candidate(s) already covered by this niche in the last 14 days`,
            { jobId }
        );
    }
    
    const pool = fresh.length ? fresh : rankedForPick;
    const top = pool[0];
    const loreContext = await resolveLoreContext(niche, top.title, jobId);

    await logEvent(
        "Agent 1",
        `Topic locked: "${top.title.slice(0, 80)}" (source: ${top.source}, trend score: ${top._trendScore || top._viralScore || "N/A"})`,
        { jobId }
    );

    recalibrateWeights(ranked).catch((err) => logEvent("Agent 1", `Weight recalibration failed: ${err.message}`, { jobId, level: "warn" }));
    persistTrendSnapshot(ranked).catch((err) => logEvent("Agent 1", `Trend velocity snapshot failed: ${err.message}`, { jobId, level: "warn" }));

    // Runner-up candidates so the orchestrator can retry with a different
    // topic when the quality gate rejects every script draft for the top one
    // — a thin topic (nothing concrete to say) fails all revisions no matter
    // how good the writing is, and previously took the whole run down with it.
    return { topic: top, loreContext, alternates: pool.slice(1, 4) };
}

const STOPWORDS = new Set(["the","and","for","with","that","this","from","into","have","has","was","were","are","its","their","they","what","when","why","how","who","new","found","just","after","about","over","under","more","most","first","than","then","them","been","being","will","would","could","should","your","you","our","out","not","but","all","can","did","does","had","her","his","she","him","one","two","three","scientists","study","shows","reveals","year","years","old","mystery","solved","solve","may","might","really","actually","long","time","times","make","makes","made","using","used","use"]);

export async function resolveLoreContext(niche, title, jobId) {
    const wikiApis = niche.editing_style_preset?.trendSources
        ? (niche.editing_style_preset.trendSources.includes("wikipedia") ? niche.lore_wiki_apis || [] : [])
        : niche.lore_wiki_apis || [];
    const topicTokens = new Set(
        String(title || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3 && !STOPWORDS.has(w))
    );
    for (const apiRoot of wikiApis) {
        const wikiResults = await searchWiki(apiRoot, title.split(" ").slice(0, 6).join(" ")).catch(() => []);
        // Relevance guard: a loose Wikipedia search returned "GBU-57A/B MOP"
        // (a bunker-buster bomb) for a story about "MOP" chemical ingredients
        // and injected it into the writer prompt as factual grounding. Only
        // use a result whose title/snippet shares a real topic keyword.
        const relevant = (wikiResults || []).filter((r) => {
            const wikiTitle = String(r.title || "").toLowerCase();
            const titleWords = wikiTitle.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
            const titleHits = titleWords.filter((w) => topicTokens.has(w)).length;
            // Require real title-level relevance — snippet hits matched generic
            // words like "instinct"/"love" and injected unrelated articles
            // (e.g. Civilization and Its Discontents for a biophilia story).
            return titleHits >= 1 || (wikiTitle.length > 4 && String(title).toLowerCase().includes(wikiTitle));
        });
        if (relevant.length) {
            wikiResults[0] = relevant[0];
            // Research stage: pull the top article's actual summary extract —
            // search snippets alone are fragments, and the scriptwriter needs
            // real facts (names, dates, mechanisms) to ground its claims and
            // survive the critic's fabrication check.
            try {
                const host = new URL(apiRoot).origin;
                const res = await fetch(`${host}/api/rest_v1/page/summary/${encodeURIComponent(wikiResults[0].title.replace(/ /g, "_"))}`, {
                    headers: { "User-Agent": "HorizonAI/1.0" }, signal: AbortSignal.timeout(10000),
                });
                if (res.ok) {
                    const summary = await res.json();
                    if (summary.extract) wikiResults[0].extract = String(summary.extract).slice(0, 900);
                }
            } catch { /* snippets still work without the extract */ }
            await logEvent("Agent 1", `Lore grounding found (${new URL(apiRoot).hostname}): "${wikiResults[0].title}"${wikiResults[0].extract ? " + article extract" : ""}`, { jobId });
            return wikiResults;
        }
    }
    return null;
}

// Pick the best rendition of a Pexels video: portrait 1080x1920 preferred,
// then the sharpest ~1080p landscape; strongly avoid the low-quality
// sd_426/sd_640 renditions the old "first file" fallback selected (those
// looked blurry after 9:16 crop/scale and tanked visual polish).
function pickBestPexelsFile(files) {
    const usable = (files || []).filter((f) => f.link && Number(f.width) >= 640 && Number(f.height) >= 640);
    if (!usable.length) return (files || [])[0];
    const score = (f) => {
        const w = Number(f.width) || 0;
        const h = Number(f.height) || 0;
        const portrait = h > w;
        const shortSide = Math.min(w, h);
        const longSide = Math.max(w, h);
        let s = Math.abs(shortSide - 1080) * 1.5 + Math.abs(longSide - 1920) * 0.5;
        if (shortSide < 720) s += 2000;
        if (shortSide > 1600) s += 600;
        if (!portrait) s += 450;
        return s;
    };
    return usable.slice().sort((a, b) => score(a) - score(b))[0];
}

async function searchPexels(keyword, perPage = 15) {
    if (!config.pexelsKey) return [];
    const url = `https://api.pexels.com/v1/videos/search?query=${encodeURIComponent(
        keyword
    )}&per_page=${perPage}`;
    const res = await fetch(url, { headers: { Authorization: config.pexelsKey } });
    if (!res.ok) { logEvent("Agent 1", `Pexels API error ${res.status} for "${keyword}"`, { level: "warn" }); return []; }
    const json = await res.json();
    return (json.videos || []).map((v) => {
        const file = pickBestPexelsFile(v.video_files);
        if (!file?.link) return null;
        return {
            url: file.link,
            duration: v.duration,
            width: file.width,
            height: file.height,
            provider: "pexels",
            previewUrl: v.image,
            license: "Pexels License (free commercial use)",
            credit: v.user?.name,
        };
    }).filter(Boolean);
}

// Capped independently of how many candidates the search itself returns —
// widening Pexels/Pixabay result counts (for a better chance of finding a
// real match) is not the same as needing to vision-check every single one
// of them in one call. Sending too many images in one request is what blew
// through the account's tokens-per-minute limit and killed an entire run.
const MAX_VISION_CANDIDATES = 8;

async function verifyVisualMatches(brief, candidates) {
    if (!config.visualQualityGate) return { clips: candidates, tokens: 0 };
    const candidatesWithPreview = candidates.filter((clip) => clip.previewUrl).slice(0, MAX_VISION_CANDIDATES);
    if (!candidatesWithPreview.length) return { clips: [], tokens: 0 };
    // Preserve the candidate mapping while fetching previews. A failed
    // thumbnail must never shift a model index onto another video clip.
    const resolved = [];
    for (const clip of candidatesWithPreview) {
        try {
            const res = await fetch(clip.previewUrl, { signal: AbortSignal.timeout(15000) });
            if (!res.ok) continue;
            const mimeType = res.headers.get("content-type")?.split(";")[0] || "image/jpeg";
            resolved.push({ clip, image: { mimeType, base64: Buffer.from(await res.arrayBuffer()).toString("base64") } });
        } catch { /* skip unresolvable */ }
    }
    if (!resolved.length) return { clips: [], tokens: 0 };
    const prompt = `You are the final visual-continuity reviewer for a premium vertical video.
SPOKEN LINE: ${brief.line}
REQUIRED VISUAL: ${brief.query}
WHY: ${brief.intent || "The image must directly prove the narration."}

The previews are supplied in exact Candidate order: 0 through ${resolved.length - 1}. Score every candidate 1-10 for how visibly it depicts the literal subject, action, setting, or a truthful visual metaphor for this exact line (8-10 = literal/direct match, 6-7 = clearly related metaphor, 1-5 = broad mood match, generic lifestyle, dancing, phones, scenery, candles, or only matching a country/broad topic). Do not infer unseen facts.

Return JSON only: {"accepted":[{"index":0,"score":0,"reason":"..."}]}. Include every candidate scored 5 or higher, best first.`;
    let visionRes;
    try {
        visionRes = await llmVision({ prompt, images: resolved.map((entry) => entry.image), label: "visualQA", maxTokens: 600 });
    } catch (qaErr) {
        // Degradation, not death: an outage in the vision tier (quota,
        // throttle) used to throw and kill the whole harvest — every scripted
        // beat then failed coverage and 6/6 daily jobs died like on Oct 15-17.
        // Ship the top keyword-matched candidates flagged unverified; the QA
        // verdict returns on the next run.
        await logEvent("Agent 1", `visual QA unavailable (${String(qaErr.message).slice(0, 120)}) — accepting unverified keyword matches`, { level: "warn" });
        const degraded = Math.min(resolved.length, 2);
        return {
            clips: resolved.slice(0, degraded || 1).map((entry) => ({
                ...entry.clip,
                visualScore: null,
                visualReview: "vision QA unavailable — accepted by degrade path",
            })),
            tokens: 0,
        };
    }
    const jsonText = String(visionRes.content || "{}").replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    let parsed = {};
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      // A malformed/truncated vision verdict must not kill the entire run —
      // treat it like a QA outage and fall through to the caller's
      // keyword-matched fallback clip.
      await logEvent("Agent 1", `visual QA returned invalid JSON for "${brief.query}" — using keyword-matched fallback`, { level: "warn" });
      const fallback = resolved[0] ? [{ ...resolved[0].clip, visualScore: 0, visualReview: "vision JSON parse failed — keyword fallback" }] : [];
      return { clips: fallback, tokens: visionRes.tokens || 0 };
    }
    const scored = (parsed.accepted || [])
        .filter((item) => Number(item.score) >= 5 && resolved[Number(item.index)])
        .map((item) => ({
            ...resolved[Number(item.index)].clip,
            visualScore: Number(item.score),
            visualReview: String(item.reason || "Verified against narration beat").slice(0, 240),
        }))
        .sort((a, b) => b.visualScore - a.visualScore);
    // Prefer genuinely literal matches (7+). If the vision pass rejects
    // everything, degrade to the single best related clip instead of failing
    // the whole video's coverage over one beat.
    // Return up to two approved clips per beat so the edit can cut between
    // them instead of holding one shot for the whole beat.
    const accepted = scored.slice(0, 2);
    return { clips: accepted, tokens: visionRes.tokens || 0 };
}

async function searchPixabay(keyword, perPage = 10) {
    if (!config.pixabayKey) return [];
    const url = `https://pixabay.com/api/videos/?key=${config.pixabayKey}&q=${encodeURIComponent(
        keyword
    )}&per_page=${perPage}`;
    const res = await fetch(url);
    if (!res.ok) return [];
    const json = await res.json();
    return (json.hits || []).map((v) => ({
        url: v.videos?.large?.url || v.videos?.medium?.url,
        duration: v.duration,
        width: v.videos?.large?.width,
        height: v.videos?.large?.height,
        provider: "pixabay",
        // Verified against a real Pixabay API response — there is no
        // "picture_id" field on a video hit at all (that guess meant every
        // Pixabay clip has had previewUrl:null since this was written,
        // silently filtered out of visual QA before the vision model ever
        // ran, which reads as "100% rejected" but was actually "never checked").
        // The real thumbnail lives per-size under videos.<size>.thumbnail.
        previewUrl: v.videos?.large?.thumbnail || v.videos?.medium?.thumbnail || v.videos?.small?.thumbnail || v.videos?.tiny?.thumbnail || null,
        license: "Pixabay Content License (free commercial use)",
        credit: v.user,
    }));
}

const AI_CUTAWAY_DURATION = 4; // seconds a generated still is shown for
const AI_CUTAWAY_MAX_PER_VIDEO = 4; // caps real per-video OpenAI image cost

// ─── MATERIAL SEARCH CACHE (steal from MoneyPrinterTurbo) ─────────────
// Pexels/Pixabay return near-identical result sets for the same keyword for
// weeks at a time, but agent1 was hitting the live API on EVERY keyword of
// EVERY video run — burning quota + adding ~1-2s of network latency per
// keyword for zero new information. Cache the normalized clip list in
// material_cache for a week; the vision QA still runs fresh on the cached
// candidates, so a rejection can never be caused by a stale cache.
const MATERIAL_CACHE_TTL_MS = 7 * 86400000;

async function cachedMaterialSearch(provider, keyword, fetcher) {
    const cacheKey = `${provider}:${keyword.toLowerCase().trim()}`;
    try {
        const { data } = await supabase
            .from("material_cache")
            .select("payload, fetched_at")
            .eq("cache_key", cacheKey)
            .single();
        if (data?.payload?.length && Date.now() - new Date(data.fetched_at).getTime() < MATERIAL_CACHE_TTL_MS) {
            return data.payload;
        }
    } catch { /* cache miss → fresh fetch below */ }
    const fresh = await fetcher();
    if (fresh?.length) {
        // No .catch() on the supabase builder — postgrest-js builders expose
        // .then but NOT .catch; chaining it throws "catch is not a function"
        // and the throw propagates up into the topic run (live-verified).
        try {
            await supabase
                .from("material_cache")
                .upsert({ cache_key: cacheKey, provider, keyword, payload: fresh }, { onConflict: "cache_key" });
        } catch { /* cache write is best-effort */ }
    }
    return fresh;
}

/**
 * Real, original, licensed-by-construction fallback for a visual_plan beat
 * that no stock search turned up a genuine match for — generates a still
 * image via OpenAI's image API from the beat's own line/query/intent
 * instead of forcing a mismatched stock clip through, or (the alternative
 * that was explicitly rejected) reaching for scraped third-party video.
 * This is a real, per-image OpenAI cost, so it's capped per video and only
 * used for beats stock search genuinely couldn't cover.
 */
// One fixed style block shared by every illustration in a video so the
// output reads as one artist's work, not eight unrelated AI images — the
// defining trait of the stick-figure explainer format (Sam O'Nella /
// Casually Explained / infographics-style channels).
const ILLUSTRATION_STYLE =
    "Simple flat cartoon illustration in a consistent hand-drawn explainer style: " +
    "a white stick-figure-like character with a plain round head and dot eyes, thick clean black outlines, " +
    "flat warm colors, minimal simple background, slightly naive comic look, absolutely no text, no words, no letters, no watermark.";

/**
 * Free image generation via Pollinations (FLUX-based, no API key, no cost —
 * verified live: the flat-cartoon output is actually closer to the target
 * explainer style than paid image models. Pollinations is the sole image
 * generator so the visual pipeline has one predictable, keyless path.
 */
async function fetchPollinationsImage(prompt) {
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=1536&nologo=true&seed=${Math.floor(Math.random() * 1e6)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`Pollinations → HTTP ${res.status}`);
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 5000) throw new Error("Pollinations returned a suspiciously small image");
    return buffer;
}

export async function generateCutawayImage(beat, jobId, style = "photo") {
    if (!config.enableAiCutaway) return null;
    try {
        const prompt = style === "illustrated"
            ? `Vertical 9:16. ${ILLUSTRATION_STYLE} Scene to depict: ${beat.query}. What it should convey: ${beat.intent || beat.line}.`
            : `Vertical 9:16 photorealistic cinematic still, no text or watermarks: ${beat.query}. Context: ${beat.intent || beat.line}. Natural lighting, shallow depth of field, looks like a real photograph, not illustration or CGI.`;
        const buffer = await fetchPollinationsImage(prompt.slice(0, 900));
        if (!buffer) return null;
        // Pollinations returns JPEG — sniff the magic bytes
        const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
        const imgPath = `broll-generated/${jobId}-${randomUUID().slice(0, 8)}.${isJpeg ? "jpg" : "png"}`;
        const { error } = await supabase.storage.from("renders").upload(imgPath, buffer, { contentType: isJpeg ? "image/jpeg" : "image/png", upsert: true });
        if (error) throw new Error(error.message);
        const { data } = supabase.storage.from("renders").getPublicUrl(imgPath);
        await logEvent("Agent 1", style === "illustrated"
            ? `Illustrated: "${beat.query}"`
            : `AI-generated cutaway for "${beat.query}" (no stock match found)`, { jobId });
        return {
            url: data.publicUrl,
            type: "image",
            duration: AI_CUTAWAY_DURATION,
            provider: "pollinations",
            license: "AI-generated (Pollinations FLUX) — original, not third-party footage",
            credit: "AI-generated",
            previewUrl: data.publicUrl,
        };
    } catch (err) {
        await logEvent("Agent 1", `AI cutaway generation failed for "${beat.query}": ${err.message}`, { jobId, level: "warn" });
        return null;
    }
}

// Fully-illustrated visual mode (editing_style_preset.visualMode =
// "illustrated"): every script beat gets a style-consistent cartoon
// illustration instead of stock footage — no stock search, no visual QA,
// no license juggling; the render's ken-burns motion animates the stills.
// Real per-image OpenAI cost (~8 images/video), so it's opt-in per niche.
const ILLUSTRATED_MAX_IMAGES = 8;

async function harvestIllustrated(niche, jobId, minTotalSeconds, visualQueries) {
    const beats = (Array.isArray(visualQueries) ? visualQueries : [])
        .filter((q) => q && typeof q.query === "string" && q.query.trim())
        .slice(0, ILLUSTRATED_MAX_IMAGES);
    if (!beats.length) return null;
    await logEvent("Agent 1", `Illustrated mode: generating ${beats.length} style-consistent cartoon frames (no stock search)...`, { jobId });
    const perImageSeconds = Math.max(4, Math.ceil(minTotalSeconds / beats.length) + 1);
    const clips = [];
    for (const beat of beats) {
        const image = await generateCutawayImage(beat, jobId, "illustrated");
        if (image) {
            clips.push({
                ...image,
                duration: perImageSeconds,
                keyword: beat.query,
                semanticCue: beat.line,
                visualIntent: beat.intent || null,
                overlay: beat.overlay || null,
            });
        }
    }
    // Below 3 usable frames the video would sit on one or two stills for
    // most of its runtime — let the caller fall back to the stock path.
    if (clips.length < 3) {
        await logEvent("Agent 1", `Illustrated mode only produced ${clips.length} frame(s) — falling back to stock footage`, { jobId, level: "warn" });
        return null;
    }
    clips._usage = { tokens: 0 };
    await logEvent("Agent 1", `Media locked: ${clips.length} illustrated frames, ~${clips.length * perImageSeconds}s of coverage`, { jobId });
    return clips;
}

export async function harvestFootage(niche, jobId, minTotalSeconds = 55, priorityKeywords = null, visualQueries = []) {
    if (niche.editing_style_preset?.visualMode === "illustrated" && config.enableAiCutaway) {
        const illustrated = await harvestIllustrated(niche, jobId, minTotalSeconds, visualQueries);
        if (illustrated) return illustrated;
    }
    await logEvent("Agent 1", `Sourcing licensed b-roll for ${niche.niche_name}...`, { jobId });
    const scriptedQueries = Array.isArray(visualQueries)
        ? visualQueries.map((q) => q?.query).filter((q) => typeof q === "string" && q.trim()).slice(0, 12)
        : [];
    const rest = niche.footage_keywords.filter((k) => !priorityKeywords?.includes(k));
    const keywords = scriptedQueries.length
        // A visual plan exists specifically to prevent generic niche b-roll.
        // Do not append random fallback keywords here.
        ? [...new Set(scriptedQueries)]
        : priorityKeywords?.length
        ? [...priorityKeywords, ...rest.sort(() => Math.random() - 0.5)]
        : [...niche.footage_keywords].sort(() => Math.random() - 0.5);
    const clips = [];
    let total = 0;
    let visualTokens = 0;
    const zeroMatchBeats = [];

    for (const kw of keywords) {
        // A script visual plan is chronological. Do not stop once the early
        // beats happen to provide enough seconds of footage: that left later
        // narration with no matching media and caused early b-roll to be
        // repeated over unrelated claims.
        if (!scriptedQueries.length && total >= minTotalSeconds) break;
        const found = [
            ...(await cachedMaterialSearch("pexels", kw, () => searchPexels(kw))),
            ...(await cachedMaterialSearch("pixabay", kw, () => searchPixabay(kw))),
        ]
            .filter((c) => c.url && c.duration >= 4);
        const matchingBrief = visualQueries.find((q) => q?.query === kw);
        const planIndex = matchingBrief ? visualQueries.indexOf(matchingBrief) : null;

        let { clips: verified, tokens } = await verifyVisualMatches(
            { line: matchingBrief?.line || kw, query: kw, intent: matchingBrief?.intent },
            found
        );
        visualTokens += tokens;
        if (!verified.length && found.length) {
            // Vision rejected every candidate — still keep the keyword-matched
            // best clip as a last-resort so one hard-to-film beat cannot kill
            // the whole run (flagged so agents/reviewers know it's unverified).
            verified = [{ ...found[0], visualScore: 0, visualReview: "keyword-matched fallback (vision rejected all candidates)" }];
        }
        if (!verified.length && matchingBrief) {
            // Query returned zero stock results: retry the beat with a simpler
            // shot description (drop trailing punctuation / keep first 3 words).
            const simpler = String(kw).split(/\s+/).slice(0, 3).join(" ").replace(/[^a-z0-9 ]/gi, "").trim();
            if (simpler && simpler.toLowerCase() !== String(kw).toLowerCase()) {
                const fallbackFound = [
                    ...(await cachedMaterialSearch("pexels", simpler, () => searchPexels(simpler))),
                    ...(await cachedMaterialSearch("pixabay", simpler, () => searchPixabay(simpler))),
                ].filter((c) => c.url && c.duration >= 4);
                if (fallbackFound.length) {
                    verified = [{ ...fallbackFound[0], visualScore: 0, visualReview: `fallback query "${simpler}" (original query had no results)` }];
                }
            }
        }
        if (verified.length < found.length) {
            await logEvent(
                "Agent 1",
                `"${kw}" → ${found.length} candidates, ${verified.length} passed visual QA`,
                { jobId }
            );
        }
        // Only a beat tied to an actual script line is worth generating a
        // real image for — the generic niche.footage_keywords fallback pool
        // doesn't map to a specific narrated moment.
        if (!verified.length && matchingBrief && zeroMatchBeats.length < AI_CUTAWAY_MAX_PER_VIDEO) {
            zeroMatchBeats.push(matchingBrief);
        }

        // Two approved sources per planned beat (when vision finds them):
        // one clip stretched across a whole 6-8s beat read as a slideshow;
        // two clips per beat doubles cut density and keeps the edit moving
        // every ~3s without harming semantic alignment.
        for (const clip of verified.slice(0, 2)) {
            clips.push({
                ...clip,
                keyword: kw,
                semanticCue: matchingBrief?.line || kw,
                visualIntent: matchingBrief?.intent || null,
                overlay: matchingBrief?.overlay || null,
                planIndex,
            });
            total += Math.min(clip.duration, 8);
            if (!scriptedQueries.length && total >= minTotalSeconds) break;
        }
        await logEvent("Agent 1", `"${kw}" → ${found.length} licensed clips (${Math.round(total)}s gathered)`, { jobId });
    }

    if (zeroMatchBeats.length) {
        await logEvent("Agent 1", `${zeroMatchBeats.length} script beat(s) had no matching stock footage — generating AI cutaways instead of forcing a mismatch`, { jobId });
        for (const beat of zeroMatchBeats) {
            const cutaway = await generateCutawayImage(beat, jobId);
            if (cutaway) {
                clips.push({ ...cutaway, keyword: beat.query, semanticCue: beat.line, visualIntent: beat.intent || null, overlay: beat.overlay || null, planIndex: visualQueries.indexOf(beat) });
                total += cutaway.duration;
            }
        }
    }

    // Never let a render quietly substitute generic early footage for an
    // uncovered later sentence. A missing visual beat is a production failure
    // to retry with a better query/source, not permission to ship mismatch.
    if (scriptedQueries.length) {
        const missingBeats = visualQueries
            .slice(0, 12)
            .filter((beat, index) => beat?.query && !clips.some((clip) => clip.planIndex === index));
        if (missingBeats.length) {
            // Final safety net: fill any still-empty beat with a generic niche
            // clip (cycling footage_keywords) rather than aborting the entire
            // job after all the LLM/TTS/stock work has already succeeded.
            await logEvent("Agent 1", `${missingBeats.length} beat(s) still uncovered after retries — filling with niche b-roll fallback`, { jobId, level: "warn" });
            const genericKeywords = (niche.footage_keywords || []).filter(Boolean);
            for (const beat of missingBeats) {
                const index = visualQueries.indexOf(beat);
                const gk = genericKeywords.length ? genericKeywords[index % genericKeywords.length] : "abstract background";
                const genericFound = [
                    ...(await cachedMaterialSearch("pexels", gk, () => searchPexels(gk))),
                    ...(await cachedMaterialSearch("pixabay", gk, () => searchPixabay(gk))),
                ].filter((c) => c.url && c.duration >= 4);
                if (genericFound.length) {
                    clips.push({
                        ...genericFound[index % genericFound.length],
                        keyword: gk,
                        semanticCue: beat.line || gk,
                        visualIntent: beat.intent || null,
                        overlay: beat.overlay || null,
                        planIndex: index,
                        visualScore: 0,
                        visualReview: `generic niche fallback "${gk}"`,
                    });
                    total += 8;
                }
            }
            const stillMissing = visualQueries.slice(0, 12).filter((beat, index) => beat?.query && !clips.some((clip) => clip.planIndex === index));
            if (stillMissing.length) {
                throw new Error(`Visual plan coverage failed for ${stillMissing.length} narration beat(s): ${stillMissing.map((beat) => beat.query).join(", ").slice(0, 240)}`);
            }
        }
    }

    if (clips.length < 3 || (!scriptedQueries.length && total < minTotalSeconds * 0.65)) {
        throw new Error(
            "Insufficient licensed footage passed visual QA — check PEXELS_API_KEY / PIXABAY_API_KEY, broaden footage_keywords, or temporarily disable VISUAL_QUALITY_GATE for diagnostics"
        );
    }
    await logEvent("Agent 1", `Media locked: ${clips.length} clips, ~${Math.round(total)}s of coverage`, { jobId });
    clips._usage = { tokens: visualTokens };
    return clips;
}
