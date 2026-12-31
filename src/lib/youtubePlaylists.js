/**
 * Auto-playlists: every published Short is sorted into a high-intent playlist
 * (Money & Wealth / AI & Tech / Health & Body / Science & Space / default) so
 * the channel gets bingeable shelves from day one — more session watch time,
 * more channel-page discovery, more returning viewers.
 */
import { youtubeClient } from "./youtubeClient.js";
import { logEvent } from "../supabase.js";

const cache = new Map();

export function playlistCategoryFor(title = "", hashtags = [], description = "", nicheName = "") {
  // Dedicated shelf for the Indian viral / Gen-Z trending lane (kept out of
  // the evergreen money/health/science playlists so binge sessions stay on-topic).
  if (/trend|viral/i.test(String(nicheName || ""))) {
    return { name: "Trending & Viral", description: "Fast 30-second Hindi breakdowns of the internet moments, film, cricket and celebrity stories everyone is talking about." };
  }
  if (/safebyte|privacy|cyber|security/i.test(String(nicheName || ""))) {
    return { name: "Privacy & Security", description: "Practical 30-second cyber-safety checks — scams, phone privacy, data leaks and the exact settings that protect you." };
  }
  const hay = `${title} ${(hashtags || []).join(" ")} ${description}`.toLowerCase();
  const cats = [
    {
      name: "Money & Wealth",
      description: "Sharp 30-second breakdowns on money, investing, markets and the financial traps hiding in plain sight.",
      re: /\b(money|invest|fund|stock|market|bank|credit|loan|tax|salary|wealth|saving|savings|portfolio|mutual|insurance|inflation|rent|retirement|crypto|debt|fd|deposit|economy|finance|financial|silver|gold)\b/,
      hi: ["पैसा", "पैसे", "निवेश", "शेयर", "बाजार", "बैंक", "फंड", "कर्ज", "टैक्स", "सैलरी", "बचत", "सोना", "चांदी", "मुद्रा", "अर्थव्यवस्था", "बीमा", "क्रिप्टो", "जमा", "रुपया", "महंगाई"],
    },
    {
      name: "AI & Tech",
      description: "30-second explainers on AI, software, gadgets and the technology rewriting everyday life.",
      re: /\b(ai|artificial intelligence|chatgpt|gemini|robot|software|app|computer|phone|smartphone|chip|tech|technology|coding|internet|data|algorithm|cyber|silicon|gpu|cloud|electric|ev|battery)\b/,
      hi: ["एआई", "कंप्यूटर", "मोबाइल", "फोन", "इंटरनेट", "तकनीक", "टेक", "रोबोट", "ऐप", "सॉफ्टवेयर", "चिप", "डेटा", "इलेक्ट्रिक", "बैटरी", "गाड़ी"],
    },
    {
      name: "Health & Body",
      description: "Short science-backed breakdowns on your brain, body, sleep, food and longevity.",
      re: /\b(health|brain|sleep|body|diet|food|eat|eating|exercise|workout|muscle|fat|weight|cancer|medicine|medical|drug|hormone|skin|heart|blood|cell|dna|virus|bacteria|pollution|chemical|thirst|water|aging|age)\b/,
      hi: ["स्वास्थ्य", "शरीर", "दिमाग", "मस्तिष्क", "नींद", "खाना", "आहार", "बीमारी", "दवा", "कैंसर", "हार्ट", "खून", "त्वचा", "प्रदूषण", "पानी", "प्यास", "उम्र", "व्यायाम", "मोटापा"],
    },
    {
      name: "Science & Space",
      description: "Curiosity-driven 30-second mysteries from space, physics, nature and discovery.",
      re: /\b(space|planet|moon|mars|titan|saturn|nasa|galaxy|universe|star|physics|quantum|light|lightning|energy|climate|tree|forest|ocean|earth|animal|evolution|science|experiment|discovery|molecule|atom|peacock|feather)\b/,
      hi: ["अंतरिक्ष", "ग्रह", "चांद", "चंद्रमा", "मंगल", "सूरज", "तारे", "विज्ञान", "बिजली", "पेड़", "जंगल", "प्रकृति", "समुद्र", "धरती", "जीव", "विकास", "प्रयोग", "अणु", "परमाणु", "रहस्य", "मोर"],
    },
  ];
  for (const cat of cats) {
    if (cat.re.test(hay) || cat.hi.some((w) => hay.includes(w))) return cat;
  }
  return { name: "30-Second Breakdowns", description: "Daily 30-second curiosity breakdowns — money, AI, health and science." };
}

export async function addVideoToPlaylist(channelKey, videoId, { title, description = "", hashtags = [], jobId = null, language = "en", nicheName = "" } = {}) {
  try {
    const yt = await youtubeClient(channelKey || "primary");
    const category = playlistCategoryFor(title, hashtags, description, nicheName);
    // Separate playlists per language keep the channel easier to sort later.
    const playlistName = language === "hi" ? `हिंदी · ${category.name}` : category.name;
    let map = cache.get(channelKey || "primary");
    if (!map) {
      const list = await yt.playlists.list({ part: ["snippet"], mine: true, maxResults: 50 });
      map = new Map((list.data.items || []).map((p) => [p.snippet.title, p.id]));
      cache.set(channelKey || "primary", map);
    }
    let playlistId = map.get(playlistName);
    if (!playlistId) {
      const created = await yt.playlists.insert({
        part: ["snippet", "status"],
        requestBody: {
          snippet: { title: playlistName, description: category.description },
          status: { privacyStatus: "public" },
        },
      });
      playlistId = created.data.id;
      map.set(playlistName, playlistId);
      await logEvent("Agent 5", `Created playlist "${playlistName}"`, { jobId });
    }
    await yt.playlistItems.insert({
      part: ["snippet"],
      requestBody: { snippet: { playlistId, resourceId: { kind: "youtube#video", videoId } } },
    });
    await logEvent("Agent 5", `Added video to playlist "${playlistName}"`, { jobId });
    return { playlistId, playlistName };
  } catch (err) {
    await logEvent("Agent 5", `Playlist add failed (non-fatal): ${String(err.message || err).slice(0, 160)}`, { jobId, level: "warn" });
    return null;
  }
}
