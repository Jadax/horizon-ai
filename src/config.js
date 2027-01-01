import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

function parseJsonEnv(name, fallback) {
  try {
    return process.env[name] ? JSON.parse(process.env[name]) : fallback;
  } catch {
    console.warn(`[config] ${name} is not valid JSON — ignoring`);
    return fallback;
  }
}

function parseArrayEnv(name, fallback = []) {
  try {
    return process.env[name] ? process.env[name].split(',').map(s => s.trim()) : fallback;
  } catch {
    return fallback;
  }
}

export const config = {
  // ─── LLM (Gemini-only) ─────────────────────────────────────────────
  // Gemini free tier — the ONLY LLM provider. No OpenAI fallback.
  geminiKey: process.env.GEMINI_API_KEY,
  // Optional extra free-tier keys (separate Google accounts/projects) to
  // rotate through when one hits its quota — settable from the dashboard's
  // Settings panel (routes/settings.js keeps these in sync live, so unlike
  // a plain array snapshot they don't need a restart to pick up a new key).
  geminiKey2: process.env.GEMINI_API_KEY_2 || null,
  geminiKey3: process.env.GEMINI_API_KEY_3 || null,

  // ─── Free TTS ──────────────────────────────────────────────────────
  // Defaults to 'gemini' (gemini-2.5-flash-preview-tts, 12 voices, $0 on
  // the free tier) — the ONLY TTS engine used by the pipeline. 'gtts'
  // remains the automatic fallback inside freeTTS.js if a Gemini synthesis
  // call fails, and TTS_ENGINE=gtts still works via a python3 subprocess.
  ttsEngine: process.env.TTS_ENGINE || 'gemini',
  ttsApiUrl: process.env.TTS_API_URL || 'http://localhost:5000/tts',
  ttsFallback: process.env.TTS_FALLBACK || 'edge',
  // Free Microsoft Edge neural voice used by the "edge" engine / fallback
  // (edge-tts Python package, no API key). en-IN / en-SG voices are natural
  // Indian/Southeast-Asian English options; override per niche via
  // editing_style_preset.edgeVoice.
  edgeVoice: process.env.EDGE_TTS_VOICE || 'en-IN-PrabhatNeural',
  
  // ─── Free Video Render ──────────────────────────────────────────────
  renderEngine: process.env.RENDER_ENGINE || 'ffmpeg',

  // ─── Free Stock Footage ─────────────────────────────────────────────
  pexelsKey: process.env.PEXELS_API_KEY?.trim() || null,
  pixabayKey: process.env.PIXABAY_API_KEY,
  visualQualityGate: (process.env.VISUAL_QUALITY_GATE || "true").toLowerCase() === "true",
  // Generates a still image (FLUX via Pollinations) for a script beat when no
  // real stock footage matches it, instead of forcing a mismatched clip.
  // Real per-image cost — capped at 4/video in agent1_harvester.js
  // (AI_CUTAWAY_MAX_PER_VIDEO).
  enableAiCutaway: (process.env.ENABLE_AI_CUTAWAY || "true").toLowerCase() === "true",

  // ─── Twitch (free application registration) ──────────────────────────
  twitchClientId: process.env.TWITCH_CLIENT_ID,
  twitchClientSecret: process.env.TWITCH_CLIENT_SECRET,

  // Long-form clipper (Agent 6): personal access token for YOUR OWN Vimeo
  // account — restored, was dropped in the free-stack rewrite, silently
  // disabling the "Or your own Vimeo video" dashboard form (routes/clips.js
  // degraded to always returning "not configured" rather than crashing).
  vimeoAccessToken: process.env.VIMEO_ACCESS_TOKEN,
  
  // ─── Supabase (Free tier) ───────────────────────────────────────────
  supabase: {
    url: (process.env.SUPABASE_URL || "").replace(/\/rest\/v1\/?$/, ""),
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  },
  
  // ─── YouTube Upload (Free OAuth) ────────────────────────────────────
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    redirectUri: process.env.GOOGLE_REDIRECT_URI || "http://localhost:8080/oauth2callback",
    refreshToken: process.env.GOOGLE_REFRESH_TOKEN,
    channels: (() => {
      try {
        return process.env.GOOGLE_CHANNELS ? JSON.parse(process.env.GOOGLE_CHANNELS) : {};
      } catch {
        return {};
      }
    })(),
  },

  // Instagram cross-post channels: {"leothecat":{"handle":"@LeoTheCat","user_id":"..."}}
  // Currently package-mode only (no direct IG API); used for labeled publish targets.
  instagramChannels: (() => {
    try {
      return process.env.INSTAGRAM_CHANNELS ? JSON.parse(process.env.INSTAGRAM_CHANNELS) : {};
    } catch {
      return {};
    }
  })(),

  // Instagram Graph API (Reels posting) — requires Facebook App +
  // IG Business/Creator account + long-lived Page Access Token.
  // See: https://developers.facebook.com/docs/instagram-api/guides/content-publishing
  instagram: {
    accessToken: process.env.INSTAGRAM_ACCESS_TOKEN || null,
    businessId: process.env.INSTAGRAM_BUSINESS_ID || null,
  },

  // TikTok cross-post channels: {"leothecat":{"handle":"@LeoTheCat","open_id":"..."}}  // Package-mode (no direct TikTok API yet); used for labeled publish targets.
  tiktokChannels: (() => {
    try {
      return process.env.TIKTOK_CHANNELS ? JSON.parse(process.env.TIKTOK_CHANNELS) : {};
    } catch {
      return {};
    }
  })(),

  // TikTok Content Posting API — requires app approval at developers.tiktok.com.
  // Once approved, set TIKTOK_ACCESS_TOKEN (OAuth long-lived token).
  tiktok: {
    accessToken: process.env.TIKTOK_ACCESS_TOKEN || null,
  },
  
  // Social RSS feed auth headers: {"bearer_token": {"Authorization": "Bearer xxx"}}
  socialFeedHeaders: parseJsonEnv("SOCIAL_FEED_HEADERS", {}),

  // ─── Server ──────────────────────────────────────────────────────────
  port: parseInt(process.env.PORT || "8080", 10),
  dashboardPassword: process.env.DASHBOARD_PASSWORD || "change-me",
  pipelineCron: process.env.PIPELINE_CRON || "0 3 * * *",
  videosPerRun: parseInt(process.env.VIDEOS_PER_RUN || "6", 10),
  // Global ceiling on videos produced per day across all active niches.
  // Niches each top out at editing_style_preset.videosPerDay (default 1) and
  // the daily roster rotates when there are more niches than this cap — protects
  // quality over quantity now that there are 4 active niches across 2 channels.
  dailyVideoCap: parseInt(process.env.DAILY_VIDEO_CAP || "3", 10),
  autopilot: (process.env.AUTOPILOT || "true").toLowerCase() === "true",
  // Agent 7 auto-engagement: read + classify every fresh comment and reply to
  // questions/compliments in the channel's voice. Read-only passes still run
  // (they populate the engagement ledger for the dashboard) — this only gates
  // POSTING replies. Settable live from the dashboard OPS toggle, which writes
  // process.env via applySettingsToConfig so it needs no restart.
  // Posting audience replies is an external action. Keep the engine in
  // read/classify mode until the operator explicitly enables AUTO_ENGAGE.
  autoEngage: (process.env.AUTO_ENGAGE ?? "false").toLowerCase() === "true",
  autoEngageMaxRepliesPerPass: parseInt(process.env.AUTO_ENGAGE_MAX_PER_PASS || "8", 10),
  // Default 78, measured against the critic's actual score distribution
  // (Gemini flash-lite with the calibrated rubric in contentQuality.js):
  // filler-content
  // scripts grade ~35-45, genuinely strong ones ~78-84, so 78 separates the
  // clusters. Fabrication/incoherence still hard-fail at ANY score via
  // blocking_issues. Not clamped to a floor — the previous Math.max(85, ...)
  // silently ignored lower env values and sat above where the critic ever
  // scored real work, which walled off every single run.
  contentQualityThreshold: parseInt(process.env.CONTENT_QUALITY_THRESHOLD || "78", 10),
  subtitleSyncPrecisionMs: Math.min(50, parseInt(process.env.SUBTITLE_SYNC_PRECISION_MS || "50", 10)),
  publishPlatforms: parseArrayEnv("PUBLISH_PLATFORMS", ["youtube"]),
  // Publish straight to YouTube as public on upload (default) instead of
  // staging as private for a future publishAt slot — Shorts distribution is
  // driven by the first hours of engagement, and queued private uploads were
  // part of why the channel had zero public output. Set false to restore the
  // scheduled-regional-peak behavior.
  publishImmediately: (process.env.PUBLISH_IMMEDIATELY ?? "true").toLowerCase() === "true",

  // ─── Affiliate (Optional) ──────────────────────────────────────────
  affiliate: {
    // Treat template placeholders ("your-tag-20") as unset so uploads never
    // get fake affiliate links appended.
    trackingId: process.env.AFFILIATE_TRACKING_ID && !/^your[-_]/i.test(process.env.AFFILIATE_TRACKING_ID) ? process.env.AFFILIATE_TRACKING_ID : null,
  },

  // ─── yt-dlp (free, open-source video downloader) ─────────────────────
  // Path to the yt-dlp binary. Defaults to "yt-dlp" (on PATH).
  ytDlpPath: process.env.YT_DLP_PATH || "yt-dlp",

  // ─── Leo (local cat-video niche) ────────────────────────────────────
  leoInboxDir: path.resolve(PROJECT_ROOT, process.env.LEO_INBOX_DIR || "leo_inbox"),
  // ElevenLabs cloned voice for Leo narrations (the personal-voice slot).
  // When unset, Leo uses Gemini's configured prebuilt voice. A cloned voice
  // requires the voice owner's consent and an ElevenLabs key.
  leoVoiceId: process.env.LEO_VOICE_ID || null,
  elevenlabsKey: process.env.ELEVENLABS_API_KEY || null,
  // YouTube channel URL for Leo (for reference analysis of top pet accounts).
  // Set to a top pet channel to analyze their strategy for your own content.
  leoReferenceChannel: process.env.LEO_REFERENCE_CHANNEL || null,

  // ─── Telegram approval notifications (optional, free) ──────────────
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN || null,
    chatId: process.env.TELEGRAM_CHAT_ID || null,
    // Public base URL for approve/dashboard links in messages (e.g. the
    // Railway app URL). Falls back to localhost, which only works locally.
    publicUrl: process.env.PUBLIC_URL || null,
  },
};

// YouTube token resolution now lives in lib/linkedChannels.js
// (resolveYoutubeToken) — it checks Supabase-linked channels first, falling
// back to this same GOOGLE_CHANNELS/GOOGLE_REFRESH_TOKEN env config.
