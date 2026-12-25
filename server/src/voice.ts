import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

export interface VoiceOption {
  id: string;
  name: string;
  accent: string;
  style: string;
  gender: "female" | "male";
}

export const DEFAULT_VOICE_ID = "en-US-BrianNeural";

// The free Edge endpoint throttles "Multilingual" voices to 3-9s per sentence and often drops the
// connection; the standard voice of the same name answers in well under a second.
const REPLACED_VOICE_IDS: Record<string, string> = {
  "en-US-BrianMultilingualNeural": "en-US-BrianNeural",
  "en-US-AvaMultilingualNeural": "en-US-AvaNeural",
  "en-US-EmmaMultilingualNeural": "en-US-EmmaNeural",
};

export const VOICE_CATALOG: VoiceOption[] = [
  { id: "en-US-BrianNeural", name: "Brian", accent: "US", style: "Deep & reassuring (recommended)", gender: "male" },
  { id: "en-US-JennyNeural", name: "Jenny", accent: "US", style: "Crisp & natural", gender: "female" },
  { id: "en-US-AriaNeural", name: "Aria", accent: "US", style: "Clear & articulate", gender: "female" },
  { id: "en-GB-SoniaNeural", name: "Sonia", accent: "UK", style: "Warm British", gender: "female" },
  { id: "en-US-GuyNeural", name: "Guy", accent: "US", style: "Calm & natural", gender: "male" },
  { id: "en-US-AvaNeural", name: "Ava", accent: "US", style: "Warm & expressive", gender: "female" },
  { id: "en-US-EmmaNeural", name: "Emma", accent: "US", style: "Bright & conversational", gender: "female" },
];

const ALLOWED_VOICE_IDS = new Set(VOICE_CATALOG.map((v) => v.id));

export function isValidVoiceId(voiceId: string | undefined | null): voiceId is string {
  return typeof voiceId === "string" && ALLOWED_VOICE_IDS.has(voiceId);
}

/** Canonical id for a requested or saved voice; undefined when unknown. */
export function resolveVoiceId(voiceId: unknown): string | undefined {
  if (typeof voiceId !== "string") return undefined;
  const id = REPLACED_VOICE_IDS[voiceId] ?? voiceId;
  return isValidVoiceId(id) ? id : undefined;
}

export function getVoiceConfig() {
  const hasGroq = Boolean((process.env.GROQ_API_KEY || "").trim());
  const hasOpenAI = Boolean((process.env.OPENAI_API_KEY || "").trim());
  return {
    voices: VOICE_CATALOG,
    defaultVoiceId: DEFAULT_VOICE_ID,
    whisperEnabled: hasGroq || hasOpenAI,
    ttsProvider:
      hasOpenAI && (process.env.ZEUS_TTS_PROVIDER || process.env.JOSHETTE_TTS_PROVIDER || "").toLowerCase() === "openai"
        ? "openai"
        : "neural",
  };
}

/**
 * Strip markdown formatting, code fences, URLs, and file paths so spoken
 * replies sound like natural human speech instead of punctuation soup.
 */
export function prepareTextForSpeech(raw: string): string {
  if (!raw) return "";
  let text = raw;

  // Replace fenced code blocks with a brief natural cue
  text = text.replace(/(?<![`~])(`{3,}|~{3,})(?![`~])[\s\S]*?\1[`~]*/g, " I included the code in the chat. ");

  // Signs that carry the meaning of a sum or a comparison, before the rest of their kind is taken for markup.
  text = text.replace(/(\S)[ \t]*(?:->|→|=>)[ \t]*(?=\S)/g, "$1 to ");
  text = text.replace(/(\S)[ \t]+<=?[ \t]*(?=[$€£]?\.?\d)/g, "$1 less than ").replace(/(\S)[ \t]+>=?[ \t]*(?=[$€£]?\.?\d)/g, "$1 more than ");
  text = text.replace(/(\d)[ \t]+[*×][ \t]+(?=\d)/g, "$1 times ");

  // Images and links: keep the label only. The url may hold balanced parentheses or a title.
  text = text.replace(/!\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, "$1");
  text = text.replace(/\[([^\]]*)\]\(\s*(?:<[^>]*>|(?:[^()\s]|\([^()]*\))*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g, "$1");
  text = text.replace(/<((?:[a-z][a-z0-9+.-]*:\/\/|mailto:)[^>\s]*)>/gi, "");

  // Strip bare URLs of any scheme (https, t3://, file://, ...), and the tail of a link cut in half by a chunk split
  text = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)\]>]*\)?/gi, "");
  text = text.replace(/\]\([^)\s]*\)?/g, "");
  text = text.replace(/\bwww\.[^\s)\]>]+/gi, "");
  text = text.replace(/<\/?[a-z][^>]*>/gi, " ");

  // Shorten Windows / POSIX absolute file paths to just the filename
  text = text.replace(/[A-Za-z]:\\(?:[^\s\\]+\\)+([^\s\\]+)/g, "$1");
  text = text.replace(/(?:\/[A-Za-z0-9._-]+){3,}\/([A-Za-z0-9._-]+)/g, "$1");

  // Unwrap inline code backticks
  text = text.replace(/`([^`]+)`/g, "$1");

  // Remove markdown headings, bold/italic markers, blockquotes, horizontal rules, tables
  text = text.replace(/^#{1,6}\s+/gm, "");
  text = text.replace(/^\s*[-*•]\s+/gm, "");
  text = text.replace(/^\s*\d+\.\s+/gm, "");
  text = text.replace(/^\s*>\s?/gm, "");
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, " ");
  text = text.replace(/\|/g, ", ");
  text = text.replace(/\*\*([^*]+)\*\*/g, "$1");
  text = text.replace(/__([^_]+)__/g, "$1");
  text = text.replace(/\*([^*]+)\*/g, "$1");
  text = text.replace(/(^|\s)_([^_]+)_(\s|$)/g, "$1$2$3");
  text = text.replace(/~~([^~]+)~~/g, "$1");
  text = text.replace(/[\[\]{}<>]/g, " ").replace(/\\([*_`#\[\]()])/g, "$1");

  // Remove most decorative emojis so TTS doesn't pause awkwardly
  text = text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "");

  // Normalize whitespace & newlines into smooth pauses
  text = text.replace(/\r?\n{2,}/g, ". ");
  text = text.replace(/\r?\n/g, " ");
  text = text.replace(/\s+/g, " ").trim();
  text = text.replace(/\.{2,}/g, ".");
  text = text.replace(/\.\s*\./g, ".");

  text = text.slice(0, 2400).trim();
  // Punctuation alone makes the voice return empty audio, which used to fail the whole reply.
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

/** Two in the second chunk: three can take longer to voice than the short opening sentence lasts. */
export const groupLimit = (chunkIndex: number) => (chunkIndex <= 1 ? 2 : 3);
const MAX_GROUP_CHARS = 220;
export const fitsGroup = (held: string[], next: string, limit: number) =>
  held.length < limit && held.join(" ").length + 1 + next.length <= MAX_GROUP_CHARS;

/** The first sentence stays alone so speech starts at once. The rest are voiced two or three at a time. */
export function groupSentences(sentences: string[]): string[] {
  const groups: string[][] = [];
  sentences.forEach((s, i) => {
    const last = groups.at(-1);
    if (i > 1 && last && fitsGroup(last, s, groupLimit(groups.length - 1))) last.push(s);
    else groups.push([s]);
  });
  return groups.map((g) => g.join(" "));
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatRatePercent(rate: number): string {
  const clamped = Math.min(1.4, Math.max(0.75, Number.isFinite(rate) ? rate : 1.0));
  const pct = Math.round((clamped - 1.0) * 100);
  return pct >= 0 ? `+${pct}%` : `${pct}%`;
}

const TTS_CACHE_MAX = 64;
const ttsCache = new Map<string, { buffer: Buffer; mimeType: string }>();

function getCachedTts(key: string): { buffer: Buffer; mimeType: string } | undefined {
  const hit = ttsCache.get(key);
  if (!hit) return undefined;
  // Refresh LRU recency
  ttsCache.delete(key);
  ttsCache.set(key, hit);
  return hit;
}

function putCachedTts(key: string, value: { buffer: Buffer; mimeType: string }): void {
  if (value.buffer.length > 512 * 1024) return;
  if (ttsCache.has(key)) ttsCache.delete(key);
  ttsCache.set(key, value);
  while (ttsCache.size > TTS_CACHE_MAX) {
    const oldest = ttsCache.keys().next().value;
    if (oldest !== undefined) ttsCache.delete(oldest);
    else break;
  }
}

// Persistent warm Edge TTS WebSocket pool keyed by voiceId so per-sentence synthesis
// skips the ~1-2s TLS + WebSocket + speech.config handshake on every sentence.
interface WarmEdgeEntry {
  tts: MsEdgeTTS;
  ready: Promise<void>;
  lastUsedMs: number;
}

const warmEdgeClients = new Map<string, WarmEdgeEntry>();
const WARM_TTL_MS = 45_000;

/** Edge answers a new sentence after 0.1 to 2 s at random, so openings race two connections. */
const socketKey = (voice: string, lane: number) => (lane ? `${voice}#${lane}` : voice);

function evictWarmClient(key: string, expected?: MsEdgeTTS): void {
  const existing = warmEdgeClients.get(key);
  if (!existing) return;
  if (expected && existing.tts !== expected) return;
  warmEdgeClients.delete(key);
  try {
    existing.tts.close();
  } catch {
    // ignore
  }
}

async function getWarmEdgeClient(voice: string, lane = 0): Promise<MsEdgeTTS> {
  const key = socketKey(voice, lane);
  const now = Date.now();
  const existing = warmEdgeClients.get(key);
  if (existing) {
    if (now - existing.lastUsedMs < WARM_TTL_MS) {
      existing.lastUsedMs = now;
      await existing.ready;
      return existing.tts;
    }
    evictWarmClient(key, existing.tts);
  }

  // Keep pool compact (max 4 warm voice sockets)
  while (warmEdgeClients.size >= 4) {
    const oldestKey = warmEdgeClients.keys().next().value;
    if (oldestKey) evictWarmClient(oldestKey);
    else break;
  }

  const tts = new MsEdgeTTS({ connectionTimeoutMs: 8000, synthesisTimeoutMs: 18000 });
  const ready = tts
    .setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3)
    .catch((err) => {
      evictWarmClient(key, tts);
      throw err;
    });
  warmEdgeClients.set(key, { tts, ready, lastUsedMs: now });
  await ready;
  return tts;
}

/**
 * Pre-warm the Edge TTS WebSocket right when a voice turn starts so the socket is
 * already open and handshaked before sentence 1 finishes generating.
 */
export function warmVoiceTts(voiceId?: string): void {
  // Tests say nothing aloud, and an idle line to the voice service kept them from ending.
  if (process.env.NODE_TEST_CONTEXT) return;
  const openaiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (openaiKey && (process.env.ZEUS_TTS_PROVIDER || process.env.JOSHETTE_TTS_PROVIDER || "").toLowerCase() === "openai") {
    return;
  }
  const voice = resolveVoiceId(voiceId) ?? DEFAULT_VOICE_ID;
  for (const lane of [0, 1]) {
    void getWarmEdgeClient(voice, lane).catch(() => {
      // best-effort pre-warm; synthesizeSpeech handles retries
    });
  }
}

async function runEdgeTtsOnce(tts: MsEdgeTTS, cleanText: string, rateNum: number): Promise<Buffer> {
  const { audioStream } = tts.toStream(escapeXml(cleanText), {
    rate: formatRatePercent(rateNum),
  });

  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Neural TTS timed out"));
    }, 18_000);

    audioStream.on("data", (chunk: Buffer | Uint8Array) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    audioStream.on("end", () => {
      clearTimeout(timer);
      resolve();
    });
    audioStream.on("error", (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  const buffer = Buffer.concat(chunks);
  if (buffer.length === 0) {
    throw new Error("Neural TTS returned empty audio stream");
  }
  return buffer;
}

/** The sentence the user is waiting for in silence. Asking for the next ones at the same time makes it slower. */
let opening: Promise<unknown> | null = null;
const OPENING_HOLD_MS = 1200;
/** While a shorter one plays there is no time to wait before asking for the next. */
const OPENING_MIN_CHARS = 25;

const pendingTts = new Map<string, Promise<{ buffer: Buffer; mimeType: string }>>();

/** `race` asks twice and keeps the faster answer. Use it only where the user is waiting in silence. */
export async function synthesizeSpeech(params: {
  text: string;
  voiceId?: string;
  rate?: number;
  race?: boolean;
  /** The first sentence of a spoken reply. */
  opening?: boolean;
}): Promise<{ buffer: Buffer; mimeType: string }> {
  const cleanText = prepareTextForSpeech(params.text);
  if (!cleanText) {
    throw new Error("Nothing speakable in text.");
  }

  const voice = resolveVoiceId(params.voiceId) ?? DEFAULT_VOICE_ID;
  const rateNum = typeof params.rate === "number" && Number.isFinite(params.rate) ? params.rate : 1.04;
  const provider =
    (process.env.OPENAI_API_KEY || "").trim() &&
    (process.env.ZEUS_TTS_PROVIDER || process.env.JOSHETTE_TTS_PROVIDER || "").toLowerCase() === "openai"
      ? "openai"
      : "neural";

  const cacheKey = `${provider}|${voice}|${rateNum.toFixed(2)}|${cleanText}`;
  const cached = getCachedTts(cacheKey);
  if (cached) return cached;
  // The server starts a sentence before the phone asks for it; join that work instead of repeating it.
  const pending = pendingTts.get(cacheKey);
  if (pending) return pending;
  const ahead = params.opening ? null : opening;
  const render = () => renderSpeech(provider, voice, rateNum, cleanText, cacheKey, params.race);
  const work = ahead ? Promise.race([ahead, new Promise((r) => setTimeout(r, OPENING_HOLD_MS))]).then(render) : render();
  if (params.opening && cleanText.length >= OPENING_MIN_CHARS) {
    const mine = work.catch(() => {}).then(() => { if (opening === mine) opening = null; });
    opening = mine;
  }
  pendingTts.set(cacheKey, work);
  try {
    return await work;
  } finally {
    pendingTts.delete(cacheKey);
  }
}

async function renderSpeech(provider: string, voice: string, rateNum: number, cleanText: string, cacheKey: string,
  race?: boolean): Promise<{ buffer: Buffer; mimeType: string }> {

  // Optional OpenAI TTS if explicitly enabled via ZEUS_TTS_PROVIDER=openai
  const openaiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (provider === "openai" && openaiKey) {
    const openaiVoice = voice.includes("Andrew") || voice.includes("Brian") ? "onyx" : "nova";
    const res = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        authorization: `Bearer ${openaiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.ZEUS_OPENAI_TTS_MODEL || process.env.JOSHETTE_OPENAI_TTS_MODEL || "gpt-4o-mini-tts",
        voice: openaiVoice,
        input: cleanText,
        response_format: "mp3",
        speed: Math.min(1.4, Math.max(0.75, rateNum)),
      }),
    });
    if (!res.ok) {
      throw new Error(`OpenAI TTS failed (${res.status})`);
    }
    const arr = await res.arrayBuffer();
    const out = { buffer: Buffer.from(arr), mimeType: "audio/mpeg" };
    putCachedTts(cacheKey, out);
    return out;
  }

  // Default: free, studio-quality Microsoft Edge Neural TTS over a warm persistent WebSocket
  const run = async (lane: number) => {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      let tts: MsEdgeTTS | undefined;
      try {
        tts = await getWarmEdgeClient(voice, lane);
        return await runEdgeTtsOnce(tts, cleanText, rateNum);
      } catch (err) {
        lastErr = err;
        evictWarmClient(socketKey(voice, lane), tts);
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("Neural TTS failed");
  };
  const buffer = race
    ? await Promise.any([run(0), run(1)]).catch((err: AggregateError) => { throw err.errors[0]; })
    : await run(0);
  const out = { buffer, mimeType: "audio/mpeg" };
  putCachedTts(cacheKey, out);
  return out;
}

/**
 * Optional server-side Whisper transcription when GROQ_API_KEY or OPENAI_API_KEY is configured.
 */
export async function transcribeAudio(params: {
  buffer: Buffer;
  mimeType: string;
  filename?: string;
}): Promise<string> {
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  const openaiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (!groqKey && !openaiKey) {
    throw new Error("Server transcription requires GROQ_API_KEY or OPENAI_API_KEY.");
  }

  const ext = params.mimeType.includes("mp4") || params.mimeType.includes("m4a")
    ? "m4a"
    : params.mimeType.includes("ogg")
      ? "ogg"
      : params.mimeType.includes("wav")
        ? "wav"
        : "webm";

  const form = new FormData();
  const blob = new Blob([new Uint8Array(params.buffer)], { type: params.mimeType || "audio/webm" });
  form.append("file", blob, params.filename || `voice.${ext}`);

  const endpoint = groqKey
    ? "https://api.groq.com/openai/v1/audio/transcriptions"
    : "https://api.openai.com/v1/audio/transcriptions";
  const model = groqKey
    ? process.env.ZEUS_WHISPER_MODEL || process.env.JOSHETTE_WHISPER_MODEL || "whisper-large-v3-turbo"
    : process.env.ZEUS_WHISPER_MODEL || process.env.JOSHETTE_WHISPER_MODEL || "whisper-1";
  form.append("model", model);
  form.append("language", "en");

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      authorization: `Bearer ${groqKey || openaiKey}`,
    },
    body: form,
  });

  const data = (await res.json().catch(() => ({}))) as { text?: string; error?: { message?: string } };
  if (!res.ok) {
    throw new Error(data.error?.message || `Transcription failed (${res.status})`);
  }
  return (data.text || "").trim();
}
