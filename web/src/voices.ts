export interface VoiceOption {
  id: string;
  name: string;
  accent: string;
  style: string;
  gender: "female" | "male";
}

/** Mirrors the server's VOICE_CATALOG so pickers render before /api/voice/config loads. */
export const DEFAULT_VOICE_ID = "en-US-BrianNeural";

export const VOICE_OPTIONS: VoiceOption[] = [
  { id: "en-US-BrianNeural", name: "Brian", accent: "US", style: "Deep & reassuring (recommended)", gender: "male" },
  { id: "en-US-JennyNeural", name: "Jenny", accent: "US", style: "Crisp & natural", gender: "female" },
  { id: "en-US-AriaNeural", name: "Aria", accent: "US", style: "Clear & articulate", gender: "female" },
  { id: "en-GB-SoniaNeural", name: "Sonia", accent: "UK", style: "Warm British", gender: "female" },
  { id: "en-US-GuyNeural", name: "Guy", accent: "US", style: "Calm & natural", gender: "male" },
  { id: "en-US-AvaNeural", name: "Ava", accent: "US", style: "Warm & expressive", gender: "female" },
  { id: "en-US-EmmaNeural", name: "Emma", accent: "US", style: "Bright & conversational", gender: "female" },
];
