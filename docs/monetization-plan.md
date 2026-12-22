# Monetization & Growth Plan (Dec 2026)

Research-backed operating plan for MythosVibe (single channel focus, high-RPM verticals, US/UK/CA/AU + India/SEA).

## 1) YouTube Partner Program paths (what we optimise)

| Tier | Subs | Unlocks | Fastest path for us |
|---|---|---|---|
| Expanded (partial) | 500 | Memberships, Super Thanks, Shopping | 500 subs + 3 uploads/90d + 3M Shorts views/90d (or 3K watch hours) |
| Full (ads/Premium) | 1,000 | AdSense, Premium share | 1,000 subs + 10M Shorts views/90d **or** 4,000 long-form watch hours/12mo |

- Shorts RPM is $0.01–$0.30; long-form finance/business RPM is $15–$40+ US (5–8× more for US viewers than SE Asia). Shorts = discovery + subs; long-form = watch hours + high RPM.
- July 2025 YouTube "inauthentic content" policy penalises templated spam → keep variation brief (hook/title/music axes), original SCQR/so-what angle, unique research intel.
- **Rejected**: subscriber/view/watch-time bots (`autosubscriber-youtube-bot` style repos) — violate YouTube ToS and risk termination; never used.

## 2) Engine changes already live (3.22.0)

- **Income-optimised cadence**: `DAILY_VIDEO_TARGET=2` per UTC day (two high-intent upload slots: 06:25 / 13:25 UTC); GitHub Actions 4×/day fallback cron + local Task Scheduler every 4h, DB guard prevents duplicates and watchdog auto-fails stalled jobs.
- **High-RPM topic engine**: RSS feeds for finance/AI/health/business (Mint Money, The Hindu Business, ET Industry, NerdWallet, TechCrunch, MIT Tech Review, The Conversation Business/Health) + `rpm_potential` reranker dimension (25% blend for explainer), high-RPM writer lens and humanised title rules.
- **Analytics → learning loop fixed**: per-video YouTube Analytics API (`dimensions=video`) now pulls `averageViewPercentage`, `subscribersGained`, `shares` into `quality_report`; Shorts cohort maturity lowered to 48h so Bayesian posteriors + creative feedback (winners/underperformers/hook styles) steer generation from day 3.
- **Binge/distribution**: every publish auto-files the Short into a themed playlist (Money & Wealth / AI & Tech / Health & Body / Science & Space); channel description/keywords repositioned around high-RPM topics.
- **Subscriber conversion**: description follow CTA tied to daily value, pinned debate/fill-in-the-blank comment seeded per video, consistent voice/fonts/brand, 9:16 enhanced cover thumbnails.
- **Retention/packaging**: SCQR + top-down + so-what scripts, hook archetypes, 5-candidate title selection (no listicle/advice titles), ≤4.5s cuts, beat text overlays, SFX accents, per-topic safe music with variety avoidance.

## 3) Next 90-day targets & triggers

| Horizon | Target | Action trigger |
|---|---|---|
| Day 1–14 | 2 Shorts/day, avg APV ≥45%, 1–2% sub conversion | Double down on winning topic lane; drop bottom hook/title patterns via learner; run thumbnail manually in Studio until YPP custom-Shorts thumbnails unlock |
| Day 15–45 | 500 subs (Expanded tier) | Enable memberships/Super Thanks; start weekly long-form 8–12 min deep-dives from best Short topics (watch-hours path + mid-rolls) |
| Day 46–90 | 1,000 subs + 4,000 watch hours | Apply for YPP full; long-form 2×/week; add affiliate links/product place in long-form descriptions; Shorts continue as top-of-funnel |

## 4) KPIs tracked per video (quality_report + pipeline_logs)

- Views, likes, comments, averageViewPercentage, subscribersGained, shares, hookStyle, titlePattern, duration, music energy.
- Decision rule: scale hooks/title patterns with above-median APV + subscriber conversion; retire bottom-quartile lanes after ≥3 samples; never optimise raw views alone.
