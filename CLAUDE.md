## Active Rules
- Keep scripts modular; reuse existing lib/pipeline code — never duplicate helpers.
- Prose in responses: 1-3 lines; output code/diffs directly.
- Supabase schema: ONE file — `supabase/COMPLETE_SETUP.sql`. Never separate migrations. No new columns without asking (jsonb fields like editing_style_preset are the extension point).
- Every commit: bump `package.json` version (semver), short commit summary, then `GIT_TERMINAL_PROMPT=0 git push origin master` — no confirmation.
- No new PAID API/service deps without asking (current paid-optional: ElevenLabs voice clone).
- YouTube/Twitch/Kick metadata discovery via yt-dlp is permitted.
- SCRAPE POLICY: only download platform video when the operator owns it or has explicit rights; public accessibility is not a redistribution licence.
- Never bypass paywalls, logins, DRM, or terms-of-service blocks, and never commit third-party media files to the repository.

## Response & token discipline
- Lead with the answer/diff. No preamble, recap, or fluff. Lists over paragraphs; ≤1 why-sentence per change.
- Never output whole files — targeted diffs/blocks only. Strict raw JSON without prose wrappers.
- Grep/glob before reading; don't re-read or echo context you already have. Single-turn completion; verify internally before submitting.

## Stack (near-$0/video, Gemini-only)
| Function | Primary (free) | Fallback |
|---|---|---|
| LLM text (scripts, critic, trims, format, candidate rerank) | Gemini flash-latest → flash-lite (`lib/llm.js llmJson`; optional maxTokens cap for small outputs) | none |
| TTS | Gemini TTS `gemini-2.5-flash-preview-tts` (freeTTS 'gemini') | gtts (python) |
| Word alignment | Gemini audio understanding via `lib/geminiTranscribe.js` (shared w/ Agent 6; multi-key rotation) | proportional timing (last resort) |
| Vision | Gemini inline images (`llmVision`) | none |
| Images (illustrated frames) | Pollinations FLUX, no key | none |
| Stock footage | Pexels/Pixabay + vision QA; results cached in `material_cache` (7d TTL) | AI cutaways (cap 4) |
| Music | Supabase music_library; live multi-source search (Pixabay/FMA/Incompetech via musicBrain) when empty | render silent |
| SFX | sfx_library (`npm run sfx:sync`, Pixabay SFX API) | no stinger |
| Render | in-process ffmpeg-static | — |
| Personal voice (Leo) | — | ElevenLabs clone (LEO_VOICE_ID, paid) |

## Pipeline per job (`src/pipeline/run.js`)
1. **agent1_harvester** — topics from `src/sources/*` (RSS, Reddit .rss w/ cache+pacing, Mastodon/Lemmy bot-filtered, HN, Wikimedia pageviews, Bluesky, Google Trends, GDELT, yt-dlp search). Ranked by `lib/trendScoring.js` (batched velocity lookups); ONE combined LLM rerank (curiosity × production-readiness). Topic queue falls through on gate failures.
2. **formatDecision** — word-clip vs narrated, duration, music energy+brief (per-niche prompt slice; niche pins via preset.musicEnergy).
3. **agent2_scriptwriter** — script + revisions targeting weakest critic dimensions; revision payloads carry script/title/hook only (not visual_plan). Gate = `lib/contentQuality.js` (filler ~25-45, strong ~78-90; threshold 78 default; blocking_issues hard-fail). Illustrated niches: drawable beats + ALL-CAPS `overlay` hook text. Preset.voiceBrief injects brand voice.
4. **agent1.harvestFootage** — illustrated mode renders every beat as a cartoon frame; else stock (+material_cache) + vision QA + AI cutaways.
5. **agent3_audio** — chunked TTS (≤280 chars/chunk incl. Hindi danda; attempts 1-2 strict-align, gtts 3rd) → alignment (strict = re-synthesize trigger; proportional only after final attempt). Language threaded (`hi` supported).
6. **agent4_shotstack + lib/freeVideoRender** — ffmpeg concat; ken-burns zoompan on images; xfade for all-image sets; ONE `ass=` filter (NEVER chained drawtext); per-niche caption colors + Hook overlays; ducked music; loudnorm -14 LUFS; uploads to Supabase `renders`.
7. **agent5_upload** — AUTOPILOT=true → upload/schedule (multi-channel via preset.targetChannels → `lib/linkedChannels.js` tokens); else Awaiting Approval (dashboard approve, Telegram one-tap). IG/TikTok auto-post when their tokens exist.
8. **agent7_engage** — twice-daily cron + POST /api/engage: reads fresh comments on published videos (<21d), one batched classify pass (question/compliment/critique/spam/off-topic), replies to questions/compliments in channel voice (preset.voiceBrief) via comments.insert; ledger in `engagement` table dedupes + audits; AUTO_ENGAGE gates posting (read-only otherwise).
9. Analytics — `performanceTracker` (6h stats, integer-hour upload buckets) + `closedLoopLearner` (weekly title-pattern/source-weight feedback).

## Agent 6 clipper (`agent6_clipper.js`) + routes/clips.js
upload / cc_licensed / vimeo_own / ytdlp_own sources. Always converts audio → mono mp3 (`lib/geminiTranscribe.toTranscribableMp3`) before Gemini transcription. Dialogue mode (speech ≥15%): hook-scored transcript clips, honors natural-language `describe` search intent (stored at clip_plan.describe). Action mode: audio peaks → punch-ins; callouts batched in ONE LLM call. QC = real artifact math (`buildClipQualityReport`), never fabricated scores.

## Leo (`npm run leo:sync`, src/pipeline/leo.js)
v3 clip-library engine: deep-analyzes each inbox video ONCE (frames every ~3s → all clippable moments persisted to `leo_video_library`); each run renders ONE unused clip as a standalone short, marks it used immediately after successful schedule (duplicate-post guard), cooldown between posts from same source, exhausted videos marked (never re-analyzed). QC temp files go to OS tmpdir, not inbox. Publishes to @LeoTheCat-x6y channel + IG/TikTok packages. Niche row has `editing_style_preset.localFolder:true` — runFullPipeline skips it (zero topic sources by design); only this script drives Leo. (Old v2 compilation path deleted in 3.16.0.)

## Schema & dashboard
niche_configurations columns: niche_name, active, target_sources(subreddits), rss_feeds, mastodon_tags, lemmy_communities, lore_wiki_apis, footage_keywords, social_rss_feeds, voice_profile_id, target_channel, trend_region, language, target_duration_min/max_seconds, active, editing_style_preset(jsonb). NO run_trend_sources column.
editing_style_preset keys: wordClipMode, transitions, caption{style,color}, visualMode("illustrated"), explainerMode, trendSources[], musicEnergy, pinMusicEnergy, intelSeeds[], channelCta, colorPreset, seriesHashtag, cadenceDays, uploadHourUtc, qualityThreshold, persona (Leo), petMode, voiceBrief, targetChannels/targetInstagramChannels/targetTiktokChannels, variants, localFolder, geminiVoice.
Other tables: pipeline_logs (jobs), publish_targets (cross-post), music_library, sfx_library, material_cache, engagement, clip_jobs (source_type CHECK incl ytdlp_own), leo_video_library.
Dashboard: run buttons per niche (DB-driven bar), trending explorer, SSE stream, preview+approve, publish packages, diagnostics, cost tracker (legacy estimate), Channel Routing panel, Auto-Engagement panel, AUTOPILOT/AUTO-REPLY runtime toggles (GET/POST /api/ops — settings.json override → env → default). Auth: Bearer DASHBOARD_PASSWORD or ?key= (timing-safe compare).

## Verification workflow (mandatory before every push)
1. Full sweep: every tracked .js through `node --check`.
2. Boot test: dummy env (`GEMINI_API_KEY=test SUPABASE_URL=http://localhost SUPABASE_SERVICE_ROLE_KEY=test PORT=0 node -e "import('./src/index.js')"`) with .env temporarily moved aside.
3. Behavior changes need REAL verification (live API call / rendered frame Read / pixel-diff / bandpass audio) — node --check alone has missed real bugs.
4. Delete ALL test artifacts (local, Supabase storage, test pipeline_logs rows) before `git add`.

## Environment facts
- Windows 11 dev box; real Python at `python` (gTTS); local ffmpeg 6.1.1 vs container ffmpeg-static 7.x — always use the ass= path (drawtext chains break on 7.x).
- `.env` local, gitignored (dotenv: LAST duplicate wins). Deploy env overrides code defaults — stale deploy vars can shadow new code defaults.
- Deploy: Google Cloud Run only (Railway service deleted). `gcloud run deploy horizon-ai --source . --region us-central1 --project horizon-ai-502610`. Scheduler should call `/api/run/scheduled` (awaits full run so CPU stays allocated). In-process node-cron fires only while warm.
- Reddit unauthenticated: .rss only (.json 403s), ~10 req/min budget — cache+pacing in sources/reddit.js.
- Gemini free models for THIS key: gemini-flash-latest/gemini-3.5-flash time out or 503 (do not use); gemini-3.5-flash-lite (smart tier), gemini-flash-lite-latest / gemini-3.1-flash-lite (fast/reliable), gemini-2.5-flash-preview-tts. No OpenAI.
- Supabase project slbbcuhyiqlbgoacsxhw auto-paused after ~2 months idle (DNS NXDOMAIN/521, restored via dashboard Resume). If pipeline can't reach Supabase, check for a paused free-tier project first.
- YouTube OAuth app is now "In production" (was Testing → refresh tokens expired after 7 days → invalid_grant). Scope = youtube.force-ssl + yt-analytics.readonly. Primary channel = MythosVibe (brand account under sharma.tushant@gmail.com). Local .env token is current; Cloud Run env token is stale until redeploy.
- Cloud Run project horizon-ai-502610 has billingEnabled:false (free trial ended) — `gcloud run deploy`/Scheduler API blocked; existing service returns 500.
- Live automation is dual-path, both call `npm run daily` (scripts/daily-run.mjs): (1) GitHub Actions `.github/workflows/daily.yml` at 06:25 UTC (remote, primary; repo secrets GEMINI/SUPABASE/PEXELS/PIXABAY/GOOGLE_* are set), (2) local Windows Task Scheduler "HorizonAI Daily" every 4h. The DB-backed wrapper guards against duplicates across machines (running job <45min, successful job today, or 3 attempts today → skip) and also runs stats refresh + daily learning + Agent 7 engagement every invocation.

<!-- ── VOLATILE OPS STATUS: edit freely below this line; everything above is stable and cache-friendly ── -->

## Open blockers / operator TODOs (update as things change)
- 3.23.0 multi-language + organized storage (2026-12-23/24): new active niche `Explained Hindi` (language=`hi`, region IN, target_channel `primary`, 1 video/day via `editing_style_preset.videosPerDay`) alongside English `Explained` (2/day). Hindi sources: BBC Hindi / Aaj Tak / Amar Ujala RSS, hi Wikipedia, Hindi YouTube Suggest, niche intel `relevanceLanguage=hi`; Edge neural TTS `hi-IN-MadhurNeural` (TTS_FALLBACK=edge; per-chunk primary path now passes edgeVoice; ~2.0 wps script calibration); Devanagari captions/hooks via bundled `assets/fonts/Mukta-ExtraBold.ttf` (OFL) with letter-spacing zeroed for Hindi (libass shaping breaks with positive spacing); Hindi hashtags/emphasis/lore tokenization Unicode-aware; Hindi playlists `हिंदी · <Category>`; CTA overlay "रोज़ नई कहानी — फॉलो करें" + small top follow reminder in final 2.2s on all narrated Shorts. Storage layout is now `videos|voiceovers|subtitles|covers/<language>/<niche-slug>/<jobId>...` (e.g. `hi/explained-hindi`, `en/explained`); legacy records keep their old URLs. Per-niche daily target + in-flight/attempt guards now live in `runFullPipeline` (`videosPerDay`), so one `npm run daily` call tops up each active niche (Explained 2, Hindi 1); GitHub Actions + local task run wrapper every 4h; `VIDEOS_PER_RUN=6`. Hindi market: ~600M viewers, Shorts CPM lower (~₹80-150 vs ₹200-400 English), use Hinglish loanwords (AI/SIP/UPI) naturally; separate channel not needed yet (same channel consolidates subs to 500/1000 YPP gates; keep languages sorted via playlists + storage folders). Delete/replace any broken Hindi render if prompts change.
- Resolved 2026-12-19: Supabase project resumed; YouTube token re-issued under production OAuth app (MythosVibe channel); AUTOPILOT=true + PUBLISH_IMMEDIATELY=true (uploads PUBLIC now); AUTO_ENGAGE=true.
- Flagship focus: only niche `Explained` is active (stock b-roll + Gemini TTS Charon + Poppins ExtraBold captions / Anton hook font in assets/fonts). Other 12 niches inactive. 74 pre-revamp broken-overlay renders archived + storage cleaned.
- Fixed in 3.19.0: formatDecision undefined FORMAT_SYSTEM fallback; TTS word-count rate calibrated (2.4 wps) + per-chunk exact word timing (fixes gTTS fallback/proportional drift); narration-anchored cut timing + ≤4.5s shot splitting; ASS overlay override braces bug; per-chunk TTS no mixed fallback; music license safety (NCS/Scott Buckley in mood_tags/license_note); creativeFeedback (winning hooks + viewer comments) into writer; YouTube Analytics retention/CTR fetch + daily Bayesian learner; strict Wikipedia lore relevance guard; deterministic critic false-zero fixes.
- 3.22.0 income/growth engine upgrade (see docs/monetization-plan.md): 2 Shorts/day (`DAILY_VIDEO_TARGET=2`), 4-slot GitHub Actions cron (06/10/14/18:25 UTC) + local 4h task, DB watchdog auto-fails stalled jobs >30min; per-video YouTube Analytics fixed (`dimensions=video` + sort/maxResults; pulls avgViewPercentage/subscribersGained/shares into quality_report jsonb); closedLoopLearner maturity 48h; auto-playlists (lib/youtubePlaylists.js: Money & Wealth/AI & Tech/Health & Body/Science & Space) on every publish + backfilled 8 videos; channel branding description/keywords updated via API; rpm weight raised to 25% (explainer) + anti-listicle/advice title rule; pinned comment + CTA remain. Long-form 8-12min deep-dive + affiliate is the next milestone once 500 subs/Expanded tier nears; bots/reused-content rejected.
- 3.21.0 high-RPM/large-market upgrade: `Explained` now has `highRpmFocus:true`, `targetMarkets` (US/UK/CA/AU/IN/SG/PH/ID/MY), 4 high-RPM `intelSeeds` (personal finance / AI tools / health / business psychology), 17 RSS feeds incl. The Conversation Business/Health, MIT Tech Review, TechCrunch, NerdWallet, Mint Money, The Hindu Business, ET Industry; candidate reranker adds `rpm_potential` dimension (15% blend, maxTokens 2200 fixed truncation); writer gets high-RPM angle lens + humanized-grade-7/anti-cliché prompt + humanized title rules (BANNED_WORDS extended); free Edge neural TTS (`edge-tts` via Python, 400+ voices, default en-IN-PrabhatNeural, `TTS_FALLBACK=edge`) is the quality fallback before gTTS, installed in Dockerfile + GitHub Actions; cover thumbnails get contrast/saturation/sharpening lift (9:16 1080x1920); channelCta = "Follow for a new 30-second breakdown every day."; Shorts custom-thumbnail API stays 403 (needs YPP/custom Shorts thumbnail rollout) — Studio video details has manual Upload file; covers served from Supabase renders/covers.
- 3.20.0 engine upgrades (research-backed from GitHub/Reddit/blogs 2026): SCQR + TOP-DOWN + SO-WHAT story architecture in writer + critic; 5 title candidates + hook archetypes + curated hashtags + pinned-comment prompt per video; lib/nicheIntel.js pulls real last-30d top niche Shorts via YouTube Data API and distills winning hooks/title structures/lanes into prompts; lib/creativeFeedback.js adds variation brief (anti-template: last hook/title/music axes) + winners/underperformers/hook-style data; per-topic music energy (pinMusicEnergy opt-in) + recent-track avoidance; procedurally synthesized royalty-free SFX palette seeded via `npm run sfx:seed` (sfx_library) wired into agent4 hook/payoff accents; beat text overlays for stock mode; Pexels HD renditions preferred; caption fade; description follow CTA (channelCta) + 5 hashtags; Agent 7 replies to respectful critique too; closedLoopLearner tracks hook_style dimension; title pattern insight weights retention/CTR.
- Cloud Run is dead until billing is re-enabled on horizon-ai-502610; GitHub Actions (06:25 UTC) + local Windows Task Scheduler "HorizonAI Daily" (every 4h) are the dual-path schedulers. Local dev box is only the backup now.
- Instagram/TikTok/Jamendo/Telegram still unconfigured (out of scope of single-channel YouTube push).
