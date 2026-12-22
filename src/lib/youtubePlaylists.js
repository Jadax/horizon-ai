/**
 * Auto-playlists: every published Short is sorted into a high-intent playlist
 * (Money & Wealth / AI & Tech / Health & Body / Science & Space / default) so
 * the channel gets bingeable shelves from day one — more session watch time,
 * more channel-page discovery, more returning viewers.
 */
import { youtubeClient } from "./youtubeClient.js";
import { logEvent } from "../supabase.js";

const cache = new Map();

export function playlistCategoryFor(title = "", hashtags = [], description = "") {
  const hay = `${title} ${(hashtags || []).join(" ")} ${description}`.toLowerCase();
  const cats = [
    {
      name: "Money & Wealth",
      description: "Sharp 30-second breakdowns on money, investing, markets and the financial traps hiding in plain sight.",
      re: /\b(money|invest|fund|stock|market|bank|credit|loan|tax|salary|salary|wealth|saving|savings|portfolio|mutual|insurance|inflation|rent|salary|retirement|crypto|debt|fd|deposit|economy|finance|financial)\b/,
    },
    {
      name: "AI & Tech",
      description: "30-second explainers on AI, software, gadgets and the technology rewriting everyday life.",
      re: /\b(ai|artificial intelligence|chatgpt|gemini|robot|software|app|computer|phone|smartphone|chip|tech|technology|coding|internet|data|algorithm|cyber|silicon|gpu|cloud)\b/,
    },
    {
      name: "Health & Body",
      description: "Short science-backed breakdowns on your brain, body, sleep, food and longevity.",
      re: /\b(health|brain|sleep|body|diet|food|eat|eating|exercise|workout|muscle|fat|weight|cancer|medicine|medical|drug|hormone|skin|heart|blood|cell|dna|virus|bacteria|pollution|chemical|thirst|water|aging|age)\b/,
    },
    {
      name: "Science & Space",
      description: "Curiosity-driven 30-second mysteries from space, physics, nature and discovery.",
      re: /\b(space|planet|moon|mars|titan|saturn|nasa|galaxy|universe|star|physics|quantum|light|lightning|electric|energy|climate|tree|forest|ocean|earth|animal|evolution|science|experiment|discovery|molecule|atom)\b/,
    },
  ];
  for (const cat of cats) if (cat.re.test(hay)) return cat;
  return { name: "30-Second Breakdowns", description: "Daily 30-second curiosity breakdowns — money, AI, health and science." };
}

export async function addVideoToPlaylist(channelKey, videoId, { title, description = "", hashtags = [], jobId = null } = {}) {
  try {
    const yt = await youtubeClient(channelKey || "primary");
    const category = playlistCategoryFor(title, hashtags, description);
    let map = cache.get(channelKey || "primary");
    if (!map) {
      const list = await yt.playlists.list({ part: ["snippet"], mine: true, maxResults: 50 });
      map = new Map((list.data.items || []).map((p) => [p.snippet.title, p.id]));
      cache.set(channelKey || "primary", map);
    }
    let playlistId = map.get(category.name);
    if (!playlistId) {
      const created = await yt.playlists.insert({
        part: ["snippet", "status"],
        requestBody: {
          snippet: { title: category.name, description: category.description },
          status: { privacyStatus: "public" },
        },
      });
      playlistId = created.data.id;
      map.set(category.name, playlistId);
      await logEvent("Agent 5", `Created playlist "${category.name}"`, { jobId });
    }
    await yt.playlistItems.insert({
      part: ["snippet"],
      requestBody: { snippet: { playlistId, resourceId: { kind: "youtube#video", videoId } } },
    });
    await logEvent("Agent 5", `Added video to playlist "${category.name}"`, { jobId });
    return { playlistId, playlistName: category.name };
  } catch (err) {
    await logEvent("Agent 5", `Playlist add failed (non-fatal): ${String(err.message || err).slice(0, 160)}`, { jobId, level: "warn" });
    return null;
  }
}
