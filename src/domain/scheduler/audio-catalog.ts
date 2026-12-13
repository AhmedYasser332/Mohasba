import { z } from 'zod';

/**
 * Natural, strictly NON-MUSICAL sound catalog for Mohasba offline alarms & reminders.
 * Zero melodies, zero musical scales, zero harmonic chimes.
 * Bundled sounds are 16-bit mono PCM `.wav` files (22.05 kHz) under `public/sounds/natural/`,
 * ensuring 100% playback compatibility across Windows WebView2, Linux WebKitGTK (even without
 * proprietary GStreamer plugins), Rust `rodio`, Android `MediaPlayer`/`USAGE_ALARM`, and Safari.
 */

export const BUNDLED_NATURAL_SOUND_IDS = [
  'water_drop',
  'cave_drops',
  'soft_wood',
  'pebble_tap',
  'rain_pulse',
  'rain_window',
  'rain_leaves',
  'ocean_wave',
  'mountain_stream',
  'gentle_breeze',
  'desert_breeze',
  'paper_rustle',
] as const;

export type BundledNaturalSoundId = (typeof BUNDLED_NATURAL_SOUND_IDS)[number];

export const ALARM_SOUND_IDS = [
  ...BUNDLED_NATURAL_SOUND_IDS,
  'silent',
  'custom_local',
] as const;

export type AlarmSoundId = (typeof ALARM_SOUND_IDS)[number];

export const DEFAULT_ALARM_SOUND_ID: BundledNaturalSoundId = 'water_drop';

export const AlarmSoundIdSchema = z.enum(ALARM_SOUND_IDS);

export type NaturalSoundCategory = 'water' | 'rain' | 'wood_stone' | 'wind_air';

export interface NaturalSoundMetadata {
  id: BundledNaturalSoundId;
  labelAr: string;
  descriptionAr: string;
  category: NaturalSoundCategory;
  /** Local origin-relative asset path (NEVER resolved through remote API_BASE_URL). */
  relativePath: string;
  durationSec: number;
}

export const BUNDLED_NATURAL_SOUNDS: readonly NaturalSoundMetadata[] = [
  {
    id: 'water_drop',
    labelAr: 'قطرة ماء هادئة',
    descriptionAr: 'قطرات ماء طبيعية متتالية وهادئة للتذكير اللطيف',
    category: 'water',
    relativePath: '/sounds/natural/water_drop.wav',
    durationSec: 2.2,
  },
  {
    id: 'cave_drops',
    labelAr: 'قطرات ماء بصدى',
    descriptionAr: 'قطرات ماء طبيعية بصدى هادئ وعميق',
    category: 'water',
    relativePath: '/sounds/natural/cave_drops.wav',
    durationSec: 2.6,
  },
  {
    id: 'mountain_stream',
    labelAr: 'جدول ماء جارٍ',
    descriptionAr: 'خرير ماء نقي متدفق لمدة قصيرة',
    category: 'water',
    relativePath: '/sounds/natural/mountain_stream.wav',
    durationSec: 2.5,
  },
  {
    id: 'ocean_wave',
    labelAr: 'موجة بحر هادئة',
    descriptionAr: 'انسياب هادئ لموجة بحر طبيعية',
    category: 'water',
    relativePath: '/sounds/natural/ocean_wave.wav',
    durationSec: 2.8,
  },
  {
    id: 'rain_pulse',
    labelAr: 'رذاذ مطر هادئ',
    descriptionAr: 'هطول مطر خفيف ومنتظم يوقظ الانتباه بهدوء',
    category: 'rain',
    relativePath: '/sounds/natural/rain_pulse.wav',
    durationSec: 2.5,
  },
  {
    id: 'rain_window',
    labelAr: 'مطر على الزجاج',
    descriptionAr: 'نقرات مطر ناعمة على زجاج النافذة',
    category: 'rain',
    relativePath: '/sounds/natural/rain_window.wav',
    durationSec: 2.5,
  },
  {
    id: 'rain_leaves',
    labelAr: 'مطر على أوراق الشجر',
    descriptionAr: 'همس مطر خفيف يتساقط على أوراق الشجر',
    category: 'rain',
    relativePath: '/sounds/natural/rain_leaves.wav',
    durationSec: 2.5,
  },
  {
    id: 'soft_wood',
    labelAr: 'طرقة خشب لطيفة',
    descriptionAr: 'طرقتا خشب طبيعي واضحتان للتنبيه المباشر',
    category: 'wood_stone',
    relativePath: '/sounds/natural/soft_wood.wav',
    durationSec: 2.0,
  },
  {
    id: 'pebble_tap',
    labelAr: 'نقرة حصى طبيعية',
    descriptionAr: 'نقرات حصى نهرية متزنة وواضحة',
    category: 'wood_stone',
    relativePath: '/sounds/natural/pebble_tap.wav',
    durationSec: 2.0,
  },
  {
    id: 'gentle_breeze',
    labelAr: 'نسيم شجر هادئ',
    descriptionAr: 'هبة هواء طبيعية ناعمة بين الأشجار',
    category: 'wind_air',
    relativePath: '/sounds/natural/gentle_breeze.wav',
    durationSec: 2.6,
  },
  {
    id: 'desert_breeze',
    labelAr: 'نسيم ليل هادئ',
    descriptionAr: 'نسيم هواء دافئ ومنخفض التردد',
    category: 'wind_air',
    relativePath: '/sounds/natural/desert_breeze.wav',
    durationSec: 2.6,
  },
  {
    id: 'paper_rustle',
    labelAr: 'تقليب صفحات هادئ',
    descriptionAr: 'صوت هادئ شبيه بتقليب الورق في مكتبة ساكنة',
    category: 'wood_stone',
    relativePath: '/sounds/natural/paper_rustle.wav',
    durationSec: 2.0,
  },
] as const;

const BUNDLED_SOUND_SET: ReadonlySet<string> = new Set(BUNDLED_NATURAL_SOUND_IDS);

export function isBundledNaturalSoundId(
  value: string,
): value is BundledNaturalSoundId {
  return BUNDLED_SOUND_SET.has(value);
}

export function getBundledNaturalSound(
  id: BundledNaturalSoundId,
): NaturalSoundMetadata {
  const found = BUNDLED_NATURAL_SOUNDS.find((s) => s.id === id);
  return found ?? BUNDLED_NATURAL_SOUNDS[0]!;
}

/**
 * Resolves a synced `sound_id` into a guaranteed playable sound on the current device.
 * - Preserves `'silent'` ONLY when the user explicitly chose `'silent'`.
 * - Preserves `'custom_local'` ONLY when `hasLocalCustomFile` is true on this device.
 * - Falls back to `'water_drop'` for missing local custom files or unrecognized future IDs
 *   so an alarm (e.g., Fajr wake-up) is NEVER silently muted by accident.
 */
export function resolvePlayableSoundId(
  soundId: string,
  hasLocalCustomFile: boolean,
): AlarmSoundId {
  if (soundId === 'silent') {
    return 'silent';
  }
  if (soundId === 'custom_local') {
    return hasLocalCustomFile ? 'custom_local' : DEFAULT_ALARM_SOUND_ID;
  }
  if (isBundledNaturalSoundId(soundId)) {
    return soundId;
  }
  return DEFAULT_ALARM_SOUND_ID;
}

export const MAX_CUSTOM_AUDIO_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_CUSTOM_AUDIO_DURATION_SEC = 15;

export type CustomAudioFormat = 'wav' | 'ogg' | 'mp3' | 'm4a';

export type CustomAudioValidationResult =
  | { ok: true; format: CustomAudioFormat }
  | { ok: false; code: 'EMPTY' | 'TOO_LARGE' | 'UNSUPPORTED_FORMAT' };

/**
 * Pure-TS binary magic-byte validator for device-local custom non-musical audio files.
 * Must always be paired with a real decode probe (`AudioContext.decodeAudioData` or Rust `symphonia`)
 * to enforce decoded duration <= 15s and reject corrupt/header-spoofed streams.
 */
export function validateCustomAudioBytes(
  bytes: Uint8Array,
  maxBytes: number = MAX_CUSTOM_AUDIO_BYTES,
): CustomAudioValidationResult {
  if (bytes.byteLength === 0) {
    return { ok: false, code: 'EMPTY' };
  }
  if (bytes.byteLength > maxBytes) {
    return { ok: false, code: 'TOO_LARGE' };
  }
  if (bytes.byteLength < 12) {
    return { ok: false, code: 'UNSUPPORTED_FORMAT' };
  }

  // RIFF....WAVE (WAV)
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    return { ok: true, format: 'wav' };
  }

  // OggS (OGG Vorbis / Opus)
  if (
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  ) {
    return { ok: true, format: 'ogg' };
  }

  // MP3 with ID3v2 header
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return { ok: true, format: 'mp3' };
  }

  // Raw MPEG-1/2/2.5 Layer III frame sync (strictly reject UTF-16LE BOM 0xFF 0xFE, Layer I/II, invalid bitrate/sampleRate)
  if (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) {
    const versionBits = (bytes[1]! >> 3) & 0x03;
    const layerBits = (bytes[1]! >> 1) & 0x03;
    const bitrateIndex = (bytes[2]! >> 4) & 0x0f;
    const sampleRateIndex = (bytes[2]! >> 2) & 0x03;
    if (
      versionBits !== 0x01 &&
      layerBits === 0x01 &&
      bitrateIndex !== 0x00 &&
      bitrateIndex !== 0x0f &&
      sampleRateIndex !== 0x03
    ) {
      return { ok: true, format: 'mp3' };
    }
  }

  // ISO BMFF / M4A (`ftyp` at byte offset 4 with audio-compatible brand)
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(
      bytes[8]!,
      bytes[9]!,
      bytes[10]!,
      bytes[11]!,
    );
    if (
      brand === 'M4A ' ||
      brand === 'M4B ' ||
      brand === 'mp42' ||
      brand === 'isom' ||
      brand === 'iso2'
    ) {
      return { ok: true, format: 'm4a' };
    }
  }

  return { ok: false, code: 'UNSUPPORTED_FORMAT' };
}
