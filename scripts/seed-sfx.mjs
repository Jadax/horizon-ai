/**
 * Procedurally synthesizes a small royalty-free SFX palette (no samples, no
 * licensing risk) and uploads it to Supabase `sfx_library` so agent4 can drop
 * subtle sound-design accents at the hook and payoff. Idempotent: replaces
 * rows with the same title.
 */
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

const sb = createClient(
  (process.env.SUPABASE_URL || "").replace(/\/rest\/v1\/?$/, ""),
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const SR = 44100;
function toWav(samples) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22); buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  return buf;
}
function normalize(samples, peak = 0.82) {
  const max = samples.reduce((m, x) => Math.max(m, Math.abs(x)), 0) || 1;
  return samples.map((x) => (x / max) * peak);
}
function noise() { return Math.random() * 2 - 1; }

function impactBoom(dur = 0.55) {
  const n = Math.floor(SR * dur); const out = new Float32Array(n); let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const freq = 42 + 70 * Math.exp(-t * 18);
    phase += (2 * Math.PI * freq) / SR;
    const env = Math.exp(-t * 7.5) * Math.min(1, t * 120);
    const click = noise() * Math.exp(-t * 90) * 0.18;
    out[i] = Math.sin(phase) * env * 0.95 + click;
  }
  return normalize(out);
}

function whooshRiser(dur = 0.65) {
  const n = Math.floor(SR * dur); const out = new Float32Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR; const p = t / dur;
    const alpha = 0.03 + 0.35 * p; // opening lowpass = brighter as it rises
    lp += alpha * (noise() - lp);
    const env = Math.pow(p, 1.8) * (1 - Math.pow(p, 6));
    out[i] = lp * env;
  }
  return normalize(out, 0.6);
}

function dingChime(dur = 0.55) {
  const n = Math.floor(SR * dur); const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const attack = Math.min(1, t * 250);
    out[i] = attack * (
      Math.sin(2 * Math.PI * 880 * t) * Math.exp(-t * 7) +
      0.5 * Math.sin(2 * Math.PI * 1320 * t) * Math.exp(-t * 10) +
      0.25 * Math.sin(2 * Math.PI * 1760 * t) * Math.exp(-t * 14)
    );
  }
  return normalize(out, 0.55);
}

function subDrop(dur = 0.7) {
  const n = Math.floor(SR * dur); const out = new Float32Array(n); let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const freq = 34 + 95 * Math.exp(-t * 9);
    phase += (2 * Math.PI * freq) / SR;
    const env = Math.exp(-t * 4.2) * Math.min(1, t * 100);
    out[i] = (Math.sin(phase) * 0.9 + noise() * Math.exp(-t * 30) * 0.08) * env;
  }
  return normalize(out, 0.7);
}

const SFX = [
  { title: "Impact Boom", file: "sfx-impact-boom.wav", tags: ["impact", "hook", "boom"], gen: impactBoom },
  { title: "Whoosh Riser", file: "sfx-whoosh-riser.wav", tags: ["whoosh", "riser", "transition", "hook"], gen: whooshRiser },
  { title: "Ding Chime", file: "sfx-ding-chime.wav", tags: ["ding", "chime", "payoff", "pop"], gen: dingChime },
  { title: "Sub Drop", file: "sfx-sub-drop.wav", tags: ["payoff", "impact", "drop"], gen: subDrop },
];

const titles = SFX.map((s) => s.title);
await sb.from("sfx_library").delete().in("title", titles);
for (const s of SFX) {
  const wav = toWav(s.gen());
  const storagePath = `sfx/${s.file}`;
  const { error: upErr } = await sb.storage.from("renders").upload(storagePath, wav, { contentType: "audio/wav", upsert: true });
  if (upErr) { console.error("upload failed", s.title, upErr.message); process.exitCode = 1; continue; }
  const { data: pub } = sb.storage.from("renders").getPublicUrl(storagePath);
  const { error: insErr } = await sb.from("sfx_library").insert({
    title: s.title,
    track_url: pub.publicUrl,
    tags: s.tags,
    license_note: "Original procedurally synthesized SFX - royalty-free, no attribution required",
  });
  if (insErr) { console.error("insert failed", s.title, insErr.message); process.exitCode = 1; continue; }
  console.log("seeded", s.title, s.tags.join(","), pub.publicUrl);
}
