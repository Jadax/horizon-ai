import { config } from "../config.js";
import { estimateRevenue, matchAffiliateProducts } from "./monetization.js";

const YOUTUBE_CATEGORIES = {
  finance: "Education",
  technology: "Science & Technology",
  gaming: "Gaming",
  history: "Education",
  news: "News & Politics",
  food: "Howto & Style",
};

function terms(...values) {
  return [...new Set(values.join(" ").toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((word) => word.length > 2))];
}

function youtubeTags({ niche, title, tags }) {
  const roots = terms(niche, title, ...(tags || [])).filter((w) => w.length > 2);
  const modifiers = ["explained", "facts", "story", "analysis", "guide", "video"];
  // Curated LLM tags first (they are the real search terms), then derived
  // phrases. YouTube rejects the whole upload ("invalid video keywords")
  // when the serialized tag list exceeds 500 chars — this keeps it under 450
  // with quotes/commas counted and removes illegal characters.
  const curated = (tags || []).map((t) => String(t).trim()).filter((t) => t.length > 1 && t.length <= 50);
  const candidates = [...curated, ...roots];
  for (const root of roots) for (const modifier of modifiers) candidates.push(`${root} ${modifier}`);
  for (let i = 0; i < roots.length && i < 10; i++) {
    for (let j = i + 1; j < roots.length && j < 10; j++) candidates.push(`${roots[i]} ${roots[j]}`);
  }
  const seen = new Set();
  const output = [];
  let characters = 0;
  for (const raw of candidates) {
    const tag = String(raw || "").replace(/[<>"]/g, "").trim();
    const key = tag.toLowerCase();
    if (tag.length < 2 || tag.length > 50 || seen.has(key)) continue;
    const added = tag.length + 3; // quotes + comma counted by YouTube
    if (characters + added > 450 || output.length >= 50) continue;
    seen.add(key);
    output.push(tag);
    characters += added;
  }
  return output;
}

export function buildPublishPackage({
  jobId,
  niche,
  videoUrl,
  subtitleUrl,
  syncPrecisionMs,
  duration,
  title,
  description,
  tags,
  hashtags: customHashtags = [],
  interactionGuide = null,
  thumbnailUrl,
  coverVariants,
  qualityReport,
  platforms = config.publishPlatforms,
  monetizationEnabled = Boolean(config.affiliate.trackingId),
}) {
  if (!qualityReport?.technical_pass || Number(qualityReport.overall_score) < config.contentQualityThreshold) {
    throw new Error("Cannot build publish package before all mandatory quality gates pass");
  }
  if (!subtitleUrl || Number(syncPrecisionMs) > config.subtitleSyncPrecisionMs) {
    throw new Error("Cannot build publish package without subtitles synchronized to 50ms or better");
  }

  // Keyword-phrase hashtags from agent2's tags (stolen from clipforge's SEO
  // kit): keeping phrases as single hashtags (#catvideos) beats splitting them
  // into bare words (#cat #videos) — YouTube indexes the first 3 exactly as
  // written. Niche pools add platform-specific trending tags on top below.
  const GENERIC_HASHTAGS = /^#(shorts|video|videos|news|tips|facts|explained|story|today|way|just|kill|found|lab|life|world|viral|fyp|trending|explore)$/i;
  // Unicode-aware: Devanagari/Hindi hashtags must survive normalization.
  const normalizeTag = (h) => `#${String(h || "").replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "").toLowerCase()}`;
  const providedHashtags = (Array.isArray(customHashtags) ? customHashtags : [])
    .map(normalizeTag)
    .filter((h) => h.length > 3 && !GENERIC_HASHTAGS.test(h));
  const derivedHashtags = (tags || [])
    .map((tag) => normalizeTag(String(tag).replace(/[^a-z0-9]/gi, "")))
    .filter((h) => h.length > 4 && !GENERIC_HASHTAGS.test(h));
  // Prefer the writer's curated broad+specific hashtags; top 3 are what
  // YouTube shows above the title, so order matters (broad first, then topic).
  const hashtags = [...new Set([...providedHashtags, ...derivedHashtags])].slice(0, 6);
  const affiliates = monetizationEnabled && config.affiliate.trackingId ? matchAffiliateProducts(title, description, niche) : [];
  const insertionPoint = Math.max(0, Math.min(Math.round(duration * 0.65), Math.max(0, Math.round(duration) - 1)));
  const variants = {};

  if (platforms.includes("youtube")) {
    variants.youtube = {
      title: title.slice(0, 100),
      tags: youtubeTags({ niche, title, tags }),
      category: Object.entries(YOUTUBE_CATEGORIES).find(([key]) => niche.toLowerCase().includes(key))?.[1] || "Entertainment",
      description: `${description.slice(0, 500)}\n\n${hashtags.slice(0, 3).join(" ")}`.trim(),
      madeForKids: false,
      selfDeclaredMadeForKids: false,
      // Growth optimization: pinned comment prompt seeds comment velocity.
      pinnedComment: interactionGuide
        ? String(interactionGuide).slice(0, 220)
        : affiliates.length ? `🔗 ${affiliates.map(a => a.name + ": " + a.affiliateLink).join(" | ")}` : null,
    };
  }
  if (platforms.includes("tiktok")) {
    variants.tiktok = {
      audio_recommendation: "original voiceover",
      effects: ["caption emphasis", "hook punch-in", "semantic cuts"],
      hashtags: [...hashtags, ...trendingHashtags("tiktok", niche)].slice(0, 5),
      // TikTok discovery: first 3 hashtags get the most weight
      caption: `${title.slice(0, 120)}\n.\n.\n.\n${hashtags.slice(0, 5).join(" ")}`,
    };
  }
  if (platforms.includes("instagram")) {
    // Cover generation is best-effort (freeVideoRender.js treats each of the
    // 3 thumbnail extractions independently and skips one on failure rather
    // than losing an otherwise-successful render) — a transient hiccup on
    // ONE frame extraction was observed live discarding a fully-rendered,
    // 90-scoring video over a missing THIRD cover option. Pad by repeating
    // the last available cover instead of hard-requiring exactly three; only
    // a total absence of any cover (extraction failed completely) is fatal.
    const covers = (coverVariants || []).filter(Boolean).slice(0, 3);
    if (!covers.length) throw new Error("Instagram package requires at least one cover image, but none were generated");
    while (covers.length < 3) covers.push(covers[covers.length - 1]);
    variants.instagram = {
      cover_variants: covers,
      caption: `${title}\n\n${description.slice(0, 300)}\n.\n.\n.\n${hashtags.slice(0, 10).join(" ")}`,
      altText: `${niche} short video: ${title.slice(0, 100)}`,
    };
  }
  if (platforms.includes("linkedin")) {
    variants.linkedin = {
      title: title.slice(0, 120),
      post_text: `${description}\n\n${hashtags.slice(0, 3).join(" ")}`.slice(0, 3000),
    };
  }

  return {
    video: { url: videoUrl, resolution: "1080x1920", duration_sec: Math.round(duration), thumbnailUrl: thumbnailUrl || coverVariants?.[0] || null, coverVariants: coverVariants || [] },
    subtitles: { url: subtitleUrl, sync_precision_ms: syncPrecisionMs },
    metadata: { title, description, hashtags, thumbnail: thumbnailUrl },
    platform_variants: variants,
    quality_report: qualityReport,
    monetization: {
      affiliate_links: affiliates.map((product) => ({ product: product.name, url: product.affiliateLink, insertion_point_sec: insertionPoint })),
      estimated_rpm: estimateRevenue(1000, "youtube", niche),
    },
    job_id: jobId,
  };
}

export function createPublishTargets(publishPackage, platforms = config.publishPlatforms) {
  return platforms.map((platform) => ({
    platform,
    mode: platform === "youtube" ? "direct" : "package",
    status: "package_ready",
    package: {
      video: publishPackage.video,
      subtitles: publishPackage.subtitles,
      metadata: publishPackage.metadata,
      variant: publishPackage.platform_variants[platform] || {},
      monetization: publishPackage.monetization,
    },
  }));
}

// Trending hashtag pools — rotated per platform for freshness. Keyed BOTH by
// the legacy format names (Pet/Technology/...) AND the real niche_configurations
// niche_name values (Leo, Aesthetic, ...) so per-niche hashtags actually fire.
function nichePoolFor(niche) {
  const alias = {
    "Gaming/Lore": "Gaming", "Mindful/Calm": "Mindful", "News India": "News", Explained: "Education", Psychology: "Mindful",
  };
  return alias[niche] || niche;
}
function trendingHashtags(platform, niche) {
  const seasonal = currentSeasonalHashtags();
  const key = nichePoolFor(niche);
  const nichePool = {
    Pet: { tiktok: ["#cattok", "#pettok", "#catsoftiktok", "#kittensoftiktok", "#fyp"], instagram: ["#catsofinstagram", "#petstagram", "#catlife", "#meow"] },
    Leo: { tiktok: ["#catsoftiktok", "#cattok", "#funnycats", "#catvideos", "#fyp"], instagram: ["#catsofinstagram", "#catlife", "#catlover", "#kitten", "#meow"] },
    Finance: { tiktok: ["#finance", "#moneytok", "#investing", "#wealth", "#financialfreedom"], instagram: ["#finance", "#investing", "#money", "#wealth"] },
    Technology: { tiktok: ["#techtok", "#technology", "#gadgets", "#future", "#ai"], instagram: ["#technology", "#tech", "#innovation", "#ai"] },
    Gaming: { tiktok: ["#gaming", "#gametok", "#gamer", "#gamingontiktok", "#gamingclips"], instagram: ["#gaming", "#gamer", "#videogames", "#gamingcommunity"] },
    News: { tiktok: ["#news", "#breakingnews", "#explained", "#currentevents"], instagram: ["#news", "#breakingnews", "#currentevents"] },
    Food: { tiktok: ["#foodtok", "#recipe", "#cooking", "#foodie"], instagram: ["#food", "#foodie", "#instafood", "#recipe"] },
    Travel: { tiktok: ["#traveltok", "#travel", "#wanderlust", "#placestovisit", "#fyp"], instagram: ["#travel", "#wanderlust", "#travelgram", "#bucketlist"] },
    Aesthetic: { tiktok: ["#aesthetic", "#vibes", "#cinematic", "#lifestyle"], instagram: ["#aesthetic", "#aestheticfeed", "#lifestyle", "#cinematic"] },
    Education: { tiktok: ["#learnontiktok", "#explained", "#didyouknow", "#facts", "#knowledge"], instagram: ["#education", "#didyouknow", "#learn", "#facts"] },
    Mindful: { tiktok: ["#mindfulness", "#selfcare", "#mentalhealth", "#calm", "#wellness"], instagram: ["#mindfulness", "#selfcare", "#wellness", "#mentalhealth"] },
  };
  const pool = nichePool[key]?.[platform] || nichePool[key]?.instagram || nichePool.Pet?.instagram || [];
  return [...new Set([...pool, ...seasonal])].slice(0, 5).map((t) => t.startsWith("#") ? t : `#${t}`);
}

function currentSeasonalHashtags() {
  const now = new Date();
  const month = now.getMonth();
  if (month === 11 || month === 0) return ["#christmas", "#newyear", "#holiday"];
  if (month >= 5 && month <= 7) return ["#summer", "#summervibes", "#sun"];
  if (month >= 8 && month <= 10) return ["#fall", "#autumn", "#cozy"];
  return [];
}
