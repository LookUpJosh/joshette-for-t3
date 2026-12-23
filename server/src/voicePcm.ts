import { MPEGDecoder } from "mpg123-decoder";

// Polyphase, Blackman-windowed sinc. Compute each source position from the
// absolute output frame index so fractional phase never accumulates drift.
const radius = 24;
const banks = new Map<number, Float32Array[]>();
function filters(phases: number) {
  const cached = banks.get(phases);
  if (cached) return cached;
  const bank = Array.from({length: phases}, (_, phase) => {
    const weights = new Float32Array(radius * 2);
    let sum = 0;
    for (let i = 0; i < weights.length; i++) {
      const x = Math.PI * (i - radius + 1 - phase / phases);
      const window = 0.42 + 0.5 * Math.cos(x / radius) + 0.08 * Math.cos(2 * x / radius);
      sum += weights[i] = (x === 0 ? 1 : Math.sin(x) / x) * window;
    }
    return weights.map(w => w / sum);
  });
  banks.set(phases, bank);
  return bank;
}

export function resampleVoice(samples: Float32Array, from: number, to: number) {
  if (from === to) return samples;
  if (![16000,22050,24000,32000,44100].includes(from) || ![44100,48000].includes(to) || from > to)
    throw Error("Unsupported speech sample rate");
  let a = from, b = to;
  while (b) [a,b] = [b,a % b];
  const step = from / a, phases = to / a;
  const bank = filters(phases);
  const out = new Float32Array(Math.round(samples.length * to / from));
  for (let n = 0; n < out.length; n++) {
    const first = Math.floor(n * step / phases) - radius + 1;
    const coeff = bank[(n * step) % phases];
    const end = Math.min(coeff.length, samples.length - first);
    let value = 0;
    for (let k = Math.max(0,-first); k < end; k++) value += samples[first + k] * coeff[k];
    out[n] = value;
  }
  return out;
}

// Private wire format: magic, source Hz, playback Hz, mono samples (little endian).
// ZPCM carries float32. ZP16 carries int16 at half scale, so peaks above 1 still reach the player's
// peak guard unclipped, and is half the download on a phone.
export async function renderVoicePcm(mp3: Buffer, rate: number, compact = false) {
  const decoder = new MPEGDecoder();
  try {
    await decoder.ready;
    const audio = decoder.decode(mp3);
    if (audio.errors.length || !audio.samplesDecoded || !audio.channelData.length)
      throw Error("Invalid speech");
    // mpg123 returns two identical channels for mono Edge speech.
    const [mono,right] = audio.channelData;
    if (right) for (let i=0; i<mono.length; i++) mono[i] = (mono[i] + right[i]) * 0.5;
    const pcm = resampleVoice(mono, audio.sampleRate, rate);
    const packet = Buffer.allocUnsafe(12 + pcm.length * (compact ? 2 : 4));
    packet.write(compact ? "ZP16" : "ZPCM");
    packet.writeUInt32LE(audio.sampleRate, 4);
    packet.writeUInt32LE(rate, 8);
    if (compact) {
      for (let i = 0; i < pcm.length; i++)
        packet.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(pcm[i] * 16384))), 12 + i * 2);
    } else new Float32Array(packet.buffer,packet.byteOffset + 12,pcm.length).set(pcm);
    return packet;
  } finally {
    decoder.free();
  }
}
