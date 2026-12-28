import axios from 'axios';
import { config } from '../config.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import ffmpeg from 'ffmpeg-static';

const execFileAsync = promisify(execFile);
const PRIMARY_ENGINE = config.ttsEngine || 'gtts';
const TTS_API_URL = config.ttsApiUrl || 'http://localhost:5000/tts';

// Railway/nixpacks and most Linux distros only expose 'python3'; Windows'
// standard installer only exposes 'python'. Resolved once and cached so
// every gTTS call doesn't pay for a failed spawn on the wrong platform.
let pythonBinPromise = null;
async function resolvePythonBin() {
  if (!pythonBinPromise) {
    pythonBinPromise = (async () => {
      const bins = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
      for (const bin of bins) {
        try {
          await execFileAsync(bin, ['--version'], { timeout: 5000 });
          return bin;
        } catch {}
      }
      return 'python3';
    })();
  }
  return pythonBinPromise;
}

export async function synthesizeSpeech(text, voiceId = null, options = {}) {
  const engine = options.engine || PRIMARY_ENGINE;
  try {
    switch (engine) {
      case 'gemini':
        return await synthesizeGeminiTTS(text, voiceId, options);
      case 'elevenlabs':
        return await synthesizeElevenLabs(text, voiceId, options);
      case 'gtts':
        return await synthesizeGTTS(text, options);
      case 'edge':
        return await synthesizeEdgeTTS(text, voiceId, options);
      case 'chatterbox':
        return await synthesizeChatterbox(text, voiceId, options);
      case 'fish-speech':
        return await synthesizeFishSpeech(text, voiceId, options);
      case 'coqui':
        return await synthesizeCoqui(text, voiceId, options);
      case 'piper':
        return await synthesizePiper(text, voiceId, options);
      default:
        console.warn(`[TTS] Unknown engine "${engine}", falling back to gTTS`);
        return await synthesizeGTTS(text, options);
    }
  } catch (error) {
    console.error(`[TTS] Engine (${engine}) failed:`, error.message);
    if (options.noFallback) throw error;
    console.log('[TTS] Falling back to gTTS (free, no GPU)');
    return await synthesizeGTTS(text, options);
  }
}

/**
 * Gemini TTS — FREE tier (verified live: real speech, healthy levels).
 * Returns raw PCM L16/24kHz, converted to mp3 via the bundled ffmpeg so
 * every downstream consumer (upload, whisper/gemini alignment, render mix)
 * sees the same format as the other engines.
 */
const GEMINI_VOICES = new Set(['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirhoe', 'Autonoe', 'Enceladus', 'Iapetus']);
// gemini-2.5-flash-preview-tts on this key hit its free-tier 429 quota after
// heavy runs; Gemini 3.8 Flash TTS is available with a separate quota and
// returns audio/wav. Try the preferred model first, then fall back.
const GEMINI_TTS_MODELS = [...new Set([
  process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
  'gemini-2.5-flash-preview-tts',
])];

async function synthesizeGeminiTTS(text, voiceId, options) {
  const keys = [config.geminiKey, config.geminiKey2, config.geminiKey3].filter(Boolean);
  if (!keys.length) throw new Error('GEMINI_API_KEY is not set');
  const voice = GEMINI_VOICES.has(String(voiceId)) ? String(voiceId) : 'Iapetus';
  let res = null, lastErr = null;
  // Rotate configured Gemini keys (same policy as lib/llm.js) so one key's
  // TTS quota exhaustion doesn't drop the whole voiceover to robotic gTTS.
  outer: for (const model of GEMINI_TTS_MODELS) {
    for (let i = 0; i < keys.length; i++) {
      try {
        res = await axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${keys[i]}`,
          {
            contents: [{ parts: [{ text }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
            },
          },
          { timeout: 90000 }
        );
        if (res.data?.error) throw new Error(res.data.error.message || 'Gemini TTS error');
        break outer;
      } catch (err) {
        lastErr = err;
        res = null;
        const status = err?.response?.status;
        // 429 on one TTS model is often a per-minute quota bucket; brief
        // backoff before rotating to the next key/model avoids burning
        // straight through every fallback into robotic gTTS.
        if (status === 429) await new Promise((r) => setTimeout(r, 6000));
        else if (i < keys.length - 1) await new Promise((r) => setTimeout(r, 1200));
      }
    }
  }
  if (!res) throw lastErr || new Error('Gemini TTS all keys/models failed');
  const inline = res.data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inline?.data) throw new Error('Gemini TTS returned no audio');
  const audio = Buffer.from(inline.data, 'base64');
  const mime = String(inline.mimeType || '');
  const isWav = /wav|wave/i.test(mime) || (audio[0] === 0x52 && audio[1] === 0x49 && audio[2] === 0x46 && audio[3] === 0x46);
  const isMp3 = /mpeg|mp3/i.test(mime) || (audio[0] === 0x49 && audio[1] === 0x44 && audio[2] === 0x33);
  if (isMp3) return audio;
  const tmpIn = path.join(tmpdir(), `horizon-tts-${randomUUID()}.${isWav ? 'wav' : 'pcm'}`);
  const tmpMp3 = path.join(tmpdir(), `horizon-tts-${randomUUID()}.mp3`);
  try {
    await writeFile(tmpIn, audio);
    const inputArgs = isWav
      ? ['-i', tmpIn]
      : ['-f', 's16le', '-ar', /rate=(\d+)/.exec(mime)?.[1] || '24000', '-ac', '1', '-i', tmpIn];
    await execFileAsync(ffmpeg, ['-y', ...inputArgs, '-c:a', 'libmp3lame', '-q:a', '3', tmpMp3], { timeout: 60000 });
    return await readFile(tmpMp3);
  } finally {
    await unlink(tmpIn).catch(() => {});
    await unlink(tmpMp3).catch(() => {});
  }
}

/**
 * ElevenLabs TTS — the slot for a CLONED personal voice (e.g. a family
 * member narrating pet videos). Requires ELEVENLABS_API_KEY (paid, ~$5/mo
 * Starter) and a voice id created via their Instant Voice Clone from a
 * 1-3 minute consented recording. Errors fall through synthesizeSpeech's
 * catch to gTTS like every other engine.
 */
async function synthesizeElevenLabs(text, voiceId, options) {
  if (!config.elevenlabsKey) throw new Error('ELEVENLABS_API_KEY is not set');
  if (!voiceId) throw new Error('ElevenLabs needs a voice id (the cloned voice)');
  const res = await axios.post(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
    text,
    model_id: 'eleven_multilingual_v2',
    voice_settings: { stability: 0.45, similarity_boost: 0.8 },
  }, {
    headers: { 'xi-api-key': config.elevenlabsKey, 'Content-Type': 'application/json' },
    responseType: 'arraybuffer',
    timeout: 60000,
  });
  return Buffer.from(res.data);
}

async function synthesizeChatterbox(text, voiceId, options) {
  const response = await axios.post(`${TTS_API_URL}/synthesize`, {
    text: text,
    voice: voiceId || 'default',
    speed: options.speed || 1.0,
  }, {
    responseType: 'arraybuffer',
    timeout: 60000,
  });
  return Buffer.from(response.data);
}

async function synthesizeFishSpeech(text, voiceId, options) {
  const response = await axios.post(`${TTS_API_URL}/v1/tts`, {
    text: text,
    voice_id: voiceId || 'default',
    speed: options.speed || 1.0,
  }, {
    responseType: 'arraybuffer',
    timeout: 60000,
  });
  return Buffer.from(response.data);
}

async function synthesizeCoqui(text, voiceId, options) {
  const response = await axios.post(`${TTS_API_URL}/api/tts`, {
    text: text,
    speaker: voiceId || 'default',
    speed: options.speed || 1.0,
  }, {
    responseType: 'arraybuffer',
    timeout: 60000,
  });
  return Buffer.from(response.data);
}

// Both TTS fallbacks below previously built shell command strings by
// interpolating the full AI-generated narration script directly into them
// (only quote characters were escaped) and ran them via exec(), which spawns
// a real shell — any other shell metacharacter the model happened to emit
// (backtick, $(), ;, |, newline) would have been interpreted by that shell.
// Rewritten to pass the script through a temp file and invoke the binaries
// via execFile() with an argument array, which never spawns a shell.

async function synthesizePiper(text, voiceId, options) {
  const tmpOut = path.join(tmpdir(), `horizon-tts-${randomUUID()}.wav`);
  const voice = voiceId || 'en_US-amy-medium';
  await new Promise((resolve, reject) => {
    const child = execFile('piper', ['--model', voice, '--output_file', tmpOut], { timeout: 30000 }, (err) => {
      if (err) reject(err); else resolve();
    });
    child.stdin.write(text);
    child.stdin.end();
  });
  const audio = await import('node:fs/promises').then(fs => fs.readFile(tmpOut));
  await unlink(tmpOut).catch(() => {});
  return audio;
}

/**
 * Microsoft Edge neural TTS via the free open-source `edge-tts` Python
 * package (no API key, 400+ voices incl. en-IN / en-SG / hi-IN). Used as the
 * quality fallback before robotic gTTS; also selectable via TTS_ENGINE=edge.
 */
export function resolveEdgeVoice(voiceId, options = {}) {
  return /^[a-z]{2}-[A-Z]{2}-/.test(String(voiceId || ''))
    ? String(voiceId)
    : /^[a-z]{2}-[A-Z]{2}-/.test(String(options.edgeVoice || ''))
      ? String(options.edgeVoice)
      : config.edgeVoice || 'en-IN-PrabhatNeural';
}

const EDGE_TIMINGS_SCRIPT = [
  "import asyncio, json, sys",
  "import edge_tts",
  "async def main():",
  "    text, voice, rate, out_mp3, out_json = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]",
  "    with open(text, encoding='utf-8') as f:",
  "        body = f.read().strip()",
  "    comm = edge_tts.Communicate(body, voice, rate=rate, boundary='WordBoundary')",
  "    words = []",
  "    with open(out_mp3, 'wb') as f:",
  "        async for chunk in comm.stream():",
  "            if chunk['type'] == 'audio':",
  "                f.write(chunk['data'])",
  "            elif chunk['type'] == 'WordBoundary':",
  "                words.append({'word': chunk['text'], 'start': chunk['offset'] / 1e7, 'end': (chunk['offset'] + chunk['duration']) / 1e7})",
  "    with open(out_json, 'w', encoding='utf-8') as f:",
  "        json.dump(words, f, ensure_ascii=False)",
  "asyncio.run(main())",
].join("\n");

/**
 * Edge neural TTS with real WordBoundary timestamps straight from the service
 * (no Whisper/Gemini alignment pass needed). Used for the edge-engine niches
 * (Hindi) and the edge fallback so captions stay tight without extra API calls.
 */
export async function synthesizeEdgeWithTimings(text, voiceId, options = {}) {
  const tmpText = path.join(tmpdir(), `horizon-edge-in-${randomUUID()}.txt`);
  const tmpOut = path.join(tmpdir(), `horizon-edge-${randomUUID()}.mp3`);
  const tmpJson = path.join(tmpdir(), `horizon-edge-${randomUUID()}.json`);
  const voice = resolveEdgeVoice(voiceId, options);
  const rate = options.rate || '+0%';
  await writeFile(tmpText, String(text || ''), 'utf8');
  try {
    const pythonBin = await resolvePythonBin();
    // Edge's service occasionally closes the connection before audio
    // ("ConnectionClosedBeforeAudio") under load — retry the same voice with
    // short backoff before letting the caller fall back to another engine.
    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await execFileAsync(pythonBin, ['-c', EDGE_TIMINGS_SCRIPT, tmpText, voice, rate, tmpOut, tmpJson], { timeout: 90000 });
        const audio = await readFile(tmpOut);
        if (audio.length < 1000) throw new Error('edge-tts returned empty audio');
        let words = [];
        try { words = JSON.parse(await readFile(tmpJson, 'utf8')); } catch { words = []; }
        return { audio, words: Array.isArray(words) ? words : [] };
      } catch (err) {
        lastErr = err;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 900 * attempt + Math.floor(Math.random() * 400)));
      }
    }
    throw lastErr;
  } finally {
    await unlink(tmpText).catch(() => {});
    await unlink(tmpOut).catch(() => {});
    await unlink(tmpJson).catch(() => {});
  }
}

async function synthesizeEdgeTTS(text, voiceId, options = {}) {
  const tmpText = path.join(tmpdir(), `horizon-edge-in-${randomUUID()}.txt`);
  const tmpOut = path.join(tmpdir(), `horizon-edge-${randomUUID()}.mp3`);
  const voice = resolveEdgeVoice(voiceId, options);
  const rate = options.rate || '+0%';
  await writeFile(tmpText, String(text || ''), 'utf8');
  try {
    const pythonBin = await resolvePythonBin();
    await execFileAsync(pythonBin, ['-m', 'edge_tts', '--voice', voice, `--rate=${rate}`, '--file', tmpText, '--write-media', tmpOut], { timeout: 90000 });
    const audio = await readFile(tmpOut);
    if (audio.length < 1000) throw new Error('edge-tts returned empty audio');
    return audio;
  } finally {
    await unlink(tmpText).catch(() => {});
    await unlink(tmpOut).catch(() => {});
  }
}

async function synthesizeGTTS(text, options) {
  const tmpText = path.join(tmpdir(), `horizon-tts-in-${randomUUID()}.txt`);
  const tmpOut = path.join(tmpdir(), `horizon-tts-${randomUUID()}.mp3`);
  const lang = options.lang || 'en';
  await writeFile(tmpText, text, 'utf8');
  const script = "import sys\nfrom gtts import gTTS\nwith open(sys.argv[1], encoding='utf-8') as f:\n    text = f.read()\ngTTS(text, lang=sys.argv[2]).save(sys.argv[3])\n";
  try {
    const pythonBin = await resolvePythonBin();
    await execFileAsync(pythonBin, ['-c', script, tmpText, lang, tmpOut], { timeout: 30000 });
    const audio = await import('node:fs/promises').then(fs => fs.readFile(tmpOut));
    return audio;
  } finally {
    await unlink(tmpText).catch(() => {});
    await unlink(tmpOut).catch(() => {});
  }
}

/**
 * Engine-aware health check for the dashboard diagnostics panel. Only
 * chatterbox/fish-speech/coqui are external services worth an HTTP check —
 * the default 'gtts' (and 'piper') run in-process via a local subprocess,
 * so "is it healthy" means "does python3 + the gtts module actually work",
 * not "does something answer on ttsApiUrl" (nothing does, by design, and
 * checking that previously reported the working default as "Down").
 */
export async function checkTTSEngine() {
  if (PRIMARY_ENGINE === 'gemini') return Boolean(config.geminiKey);
  if (PRIMARY_ENGINE === 'elevenlabs') return Boolean(config.elevenlabsKey);
  if (PRIMARY_ENGINE === 'edge') {
    try {
      const pythonBin = await resolvePythonBin();
      await execFileAsync(pythonBin, ['-c', 'import edge_tts'], { timeout: 8000 });
      return true;
    } catch { return false; }
  }
  if (['chatterbox', 'fish-speech', 'coqui'].includes(PRIMARY_ENGINE)) {
    try {
      const res = await axios.get(TTS_API_URL.replace(/\/(synthesize|tts)$/, '/health'), { timeout: 5000 });
      return res.status === 200;
    } catch {
      return false;
    }
  }
  if (PRIMARY_ENGINE === 'piper') {
    try {
      await execFileAsync('piper', ['--help'], { timeout: 5000 });
      return true;
    } catch {
      return false;
    }
  }
  try {
    const pythonBin = await resolvePythonBin();
    await execFileAsync(pythonBin, ['-c', 'import gtts'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}
