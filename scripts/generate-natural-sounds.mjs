#!/usr/bin/env node
/**
 * Deterministic generator for Mohasba's 12 bundled CC0 natural, strictly NON-MUSICAL
 * 16-bit mono PCM `.wav` sounds (22,050 Hz) under `public/sounds/natural/`.
 *
 * Acoustic philosophy (inspired by 3abatoro NaturalSoundEngine):
 * - Zero melodies, zero musical scales, zero harmonic chords or bells/chimes.
 * - Built purely from deterministic PRNG white/pink/brown noise, digital biquad filters,
 *   slow sub-audible natural swell envelopes, and short acoustic foley bursts (water/wood/stone/rain/wind/paper).
 */

import fs from 'node:fs';
import path from 'node:path';

const SAMPLE_RATE = 22050;
const OUT_DIR = path.resolve(process.cwd(), 'public', 'sounds', 'natural');

function createPrng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateNoise(length, color, rand) {
  const out = new Float64Array(length);
  if (color === 'white') {
    for (let i = 0; i < length; i++) {
      out[i] = rand() * 2 - 1;
    }
    return out;
  }
  if (color === 'brown') {
    let last = 0;
    for (let i = 0; i < length; i++) {
      const w = rand() * 2 - 1;
      last = (last + 0.025 * w) / 1.025;
      out[i] = last * 3.4;
    }
    return out;
  }
  // Pink noise (Paul Kellet 3-pole)
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < length; i++) {
    const w = rand() * 2 - 1;
    b0 = 0.997 * b0 + w * 0.029;
    b1 = 0.985 * b1 + w * 0.032;
    b2 = 0.95 * b2 + w * 0.048;
    out[i] = (b0 + b1 + b2 + w * 0.04) * 1.45;
  }
  return out;
}

function biquadFilter(input, type, freqHzOrFn, q) {
  const out = new Float64Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a1 = 0;
  let a2 = 0;

  const computeCoeffs = (freqHz) => {
    const clamped = Math.max(40, Math.min(SAMPLE_RATE * 0.45, freqHz));
    const w0 = (2 * Math.PI * clamped) / SAMPLE_RATE;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2 * Math.max(0.2, q));

    let rawB0 = 0;
    let rawB1 = 0;
    let rawB2 = 0;
    let rawA0 = 1 + alpha;
    let rawA1 = -2 * cosW0;
    let rawA2 = 1 - alpha;

    if (type === 'lowpass') {
      rawB0 = (1 - cosW0) / 2;
      rawB1 = 1 - cosW0;
      rawB2 = (1 - cosW0) / 2;
    } else if (type === 'highpass') {
      rawB0 = (1 + cosW0) / 2;
      rawB1 = -(1 + cosW0);
      rawB2 = (1 + cosW0) / 2;
    } else {
      // bandpass (constant 0 dB peak gain)
      rawB0 = alpha;
      rawB1 = 0;
      rawB2 = -alpha;
    }

    b0 = rawB0 / rawA0;
    b1 = rawB1 / rawA0;
    b2 = rawB2 / rawA0;
    a1 = rawA1 / rawA0;
    a2 = rawA2 / rawA0;
  };

  const isFn = typeof freqHzOrFn === 'function';
  if (!isFn) {
    computeCoeffs(freqHzOrFn);
  }

  for (let i = 0; i < input.length; i++) {
    if (isFn && (i & 15) === 0) {
      computeCoeffs(freqHzOrFn(i / SAMPLE_RATE));
    }
    const x0 = input[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

function mixInto(dest, src, startSample, gain = 1) {
  for (let i = 0; i < src.length; i++) {
    const idx = startSample + i;
    if (idx >= 0 && idx < dest.length) {
      dest[idx] += src[i] * gain;
    }
  }
}

function applyEnvelope(buf, attackSec, releaseSec) {
  const total = buf.length;
  const att = Math.max(1, Math.floor(attackSec * SAMPLE_RATE));
  const rel = Math.max(1, Math.floor(releaseSec * SAMPLE_RATE));
  for (let i = 0; i < total; i++) {
    let env = 1;
    if (i < att) {
      env = i / att;
    } else if (i > total - rel) {
      env = Math.max(0, (total - i) / rel);
    }
    buf[i] *= env;
  }
  return buf;
}

function makeDropBurst(rand, startFreq, endFreq, durSec, q = 11) {
  const len = Math.floor(durSec * SAMPLE_RATE);
  const raw = generateNoise(len, 'white', rand);
  const filtered = biquadFilter(
    raw,
    'bandpass',
    (t) => startFreq + (endFreq - startFreq) * Math.min(1, t / durSec),
    q,
  );
  const att = Math.max(1, Math.floor(0.007 * SAMPLE_RATE));
  for (let i = 0; i < len; i++) {
    const env =
      i < att
        ? i / att
        : Math.exp(-((i - att) / (len - att)) * 5.2);
    filtered[i] *= env;
  }
  return filtered;
}

function makeShortFoley(rand, color, filterType, freqHz, q, durSec, attackSec = 0.004) {
  const len = Math.floor(durSec * SAMPLE_RATE);
  const raw = generateNoise(len, color, rand);
  const filtered = biquadFilter(raw, filterType, freqHz, q);
  const att = Math.max(1, Math.floor(attackSec * SAMPLE_RATE));
  for (let i = 0; i < len; i++) {
    const env =
      i < att
        ? i / att
        : Math.exp(-((i - att) / Math.max(1, len - att)) * 5.8);
    filtered[i] *= env;
  }
  return filtered;
}

function normalizeBuffer(buf, targetPeak = 0.78) {
  let maxAbs = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs < 1e-6) return buf;
  const scale = targetPeak / maxAbs;
  for (let i = 0; i < buf.length; i++) {
    buf[i] = Math.max(-1, Math.min(1, buf[i] * scale));
  }
  return buf;
}

function encodeWav16Mono(samples) {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 4, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 4, 'ascii');
  buffer.write('fmt ', 12, 4, 'ascii');
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM linear
  buffer.writeUInt16LE(1, 22); // Mono
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * 2, 28); // ByteRate
  buffer.writeUInt16LE(2, 32); // BlockAlign
  buffer.writeUInt16LE(16, 34); // BitsPerSample
  buffer.write('data', 36, 4, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    buffer.writeInt16LE(int16, 44 + i * 2);
  }
  return buffer;
}

const SOUND_BUILDERS = {
  water_drop: (rand) => {
    const buf = new Float64Array(Math.floor(2.2 * SAMPLE_RATE));
    const bed = applyEnvelope(
      biquadFilter(generateNoise(buf.length, 'brown', rand), 'lowpass', 220, 0.7),
      0.12,
      0.35,
    );
    mixInto(buf, bed, 0, 0.08);
    const drops = [
      [0.12, 740, 1520, 0.08, 1.0],
      [0.62, 820, 1680, 0.075, 0.88],
      [1.24, 700, 1460, 0.085, 0.95],
    ];
    for (const [sec, f0, f1, dur, gain] of drops) {
      mixInto(buf, makeDropBurst(rand, f0, f1, dur, 11), Math.floor(sec * SAMPLE_RATE), gain);
    }
    return normalizeBuffer(buf, 0.8);
  },

  cave_drops: (rand) => {
    const buf = new Float64Array(Math.floor(2.6 * SAMPLE_RATE));
    const cavern = applyEnvelope(
      biquadFilter(generateNoise(buf.length, 'brown', rand), 'lowpass', 185, 0.8),
      0.2,
      0.45,
    );
    mixInto(buf, cavern, 0, 0.22);
    const hits = [
      [0.2, 680, 1380],
      [1.15, 860, 1620],
    ];
    for (const [sec, f0, f1] of hits) {
      mixInto(buf, makeDropBurst(rand, f0, f1, 0.08, 13), Math.floor(sec * SAMPLE_RATE), 0.95);
      mixInto(buf, makeDropBurst(rand, f0 * 0.92, f1 * 0.9, 0.09, 10), Math.floor((sec + 0.22) * SAMPLE_RATE), 0.35);
      mixInto(buf, makeDropBurst(rand, f0 * 0.86, f1 * 0.84, 0.1, 8), Math.floor((sec + 0.45) * SAMPLE_RATE), 0.14);
    }
    return normalizeBuffer(buf, 0.78);
  },

  mountain_stream: (rand) => {
    const buf = new Float64Array(Math.floor(2.5 * SAMPLE_RATE));
    const l1 = biquadFilter(
      generateNoise(buf.length, 'pink', rand),
      'bandpass',
      (t) => 950 + Math.sin(t * 2.7) * 240,
      0.8,
    );
    const l2 = biquadFilter(
      generateNoise(buf.length, 'white', rand),
      'bandpass',
      (t) => 2250 + Math.sin(t * 4.3) * 480,
      1.1,
    );
    mixInto(buf, l1, 0, 0.72);
    mixInto(buf, l2, 0, 0.26);
    return normalizeBuffer(applyEnvelope(buf, 0.35, 0.55), 0.72);
  },

  ocean_wave: (rand) => {
    const buf = new Float64Array(Math.floor(2.8 * SAMPLE_RATE));
    const surf = biquadFilter(
      generateNoise(buf.length, 'brown', rand),
      'lowpass',
      (t) => 240 + Math.sin((t / 2.8) * Math.PI) * 260,
      0.7,
    );
    const foam = biquadFilter(
      generateNoise(buf.length, 'pink', rand),
      'bandpass',
      (t) => 850 + Math.sin((t / 2.8) * Math.PI) * 620,
      0.65,
    );
    for (let i = 0; i < buf.length; i++) {
      const swell = Math.sin((i / buf.length) * Math.PI);
      buf[i] = surf[i] * (0.45 + 0.55 * swell) + foam[i] * 0.42 * swell * swell;
    }
    return normalizeBuffer(applyEnvelope(buf, 0.4, 0.65), 0.75);
  },

  rain_pulse: (rand) => {
    const buf = new Float64Array(Math.floor(2.5 * SAMPLE_RATE));
    const mid = biquadFilter(generateNoise(buf.length, 'pink', rand), 'bandpass', 1350, 0.45);
    const low = biquadFilter(generateNoise(buf.length, 'brown', rand), 'lowpass', 380, 0.7);
    mixInto(buf, mid, 0, 0.85);
    mixInto(buf, low, 0, 0.35);
    return normalizeBuffer(applyEnvelope(buf, 0.35, 0.55), 0.74);
  },

  rain_window: (rand) => {
    const buf = new Float64Array(Math.floor(2.5 * SAMPLE_RATE));
    const base = biquadFilter(generateNoise(buf.length, 'pink', rand), 'lowpass', 620, 0.6);
    mixInto(buf, applyEnvelope(base, 0.3, 0.5), 0, 0.65);
    for (let t = 0.15; t < 2.2; t += 0.13) {
      if (rand() < 0.72) {
        const tap = makeShortFoley(rand, 'white', 'bandpass', 2600 + rand() * 2200, 5.2, 0.028, 0.002);
        mixInto(buf, tap, Math.floor((t + rand() * 0.05) * SAMPLE_RATE), 0.35 + rand() * 0.35);
      }
    }
    return normalizeBuffer(applyEnvelope(buf, 0.12, 0.35), 0.76);
  },

  rain_leaves: (rand) => {
    const buf = new Float64Array(Math.floor(2.5 * SAMPLE_RATE));
    const canopy = biquadFilter(generateNoise(buf.length, 'white', rand), 'bandpass', 2400, 0.55);
    const soft = biquadFilter(generateNoise(buf.length, 'pink', rand), 'lowpass', 720, 0.6);
    mixInto(buf, canopy, 0, 0.45);
    mixInto(buf, soft, 0, 0.42);
    for (let t = 0.2; t < 2.15; t += 0.19) {
      if (rand() < 0.6) {
        const rustle = makeShortFoley(rand, 'white', 'highpass', 3100 + rand() * 1400, 1.5, 0.065, 0.008);
        mixInto(buf, rustle, Math.floor(t * SAMPLE_RATE), 0.32);
      }
    }
    return normalizeBuffer(applyEnvelope(buf, 0.3, 0.5), 0.72);
  },

  soft_wood: (rand) => {
    const buf = new Float64Array(Math.floor(2.0 * SAMPLE_RATE));
    const taps = [
      [0.12, 820, 4.8, 0.065, 1.0],
      [0.36, 940, 4.5, 0.06, 0.78],
      [1.05, 800, 4.8, 0.065, 0.95],
      [1.29, 920, 4.5, 0.06, 0.72],
    ];
    for (const [sec, freq, q, dur, gain] of taps) {
      mixInto(buf, makeShortFoley(rand, 'white', 'bandpass', freq, q, dur, 0.003), Math.floor(sec * SAMPLE_RATE), gain);
      mixInto(buf, makeShortFoley(rand, 'brown', 'lowpass', 260, 0.9, dur * 1.4, 0.004), Math.floor(sec * SAMPLE_RATE), gain * 0.45);
    }
    return normalizeBuffer(buf, 0.8);
  },

  pebble_tap: (rand) => {
    const buf = new Float64Array(Math.floor(2.0 * SAMPLE_RATE));
    const hits = [
      [0.14, 1550, 6.2, 0.042, 0.95],
      [0.32, 1850, 6.8, 0.036, 0.72],
      [0.92, 1500, 6.0, 0.045, 0.9],
      [1.12, 1780, 6.5, 0.038, 0.68],
      [1.48, 1620, 6.0, 0.04, 0.52],
    ];
    for (const [sec, freq, q, dur, gain] of hits) {
      mixInto(buf, makeShortFoley(rand, 'white', 'bandpass', freq, q, dur, 0.002), Math.floor(sec * SAMPLE_RATE), gain);
    }
    return normalizeBuffer(buf, 0.78);
  },

  gentle_breeze: (rand) => {
    const buf = new Float64Array(Math.floor(2.6 * SAMPLE_RATE));
    const gust = biquadFilter(
      generateNoise(buf.length, 'pink', rand),
      'bandpass',
      (t) => 460 + Math.sin((t / 2.6) * Math.PI) * 320,
      1.6,
    );
    const leaves = biquadFilter(
      generateNoise(buf.length, 'white', rand),
      'bandpass',
      1550,
      1.3,
    );
    for (let i = 0; i < buf.length; i++) {
      const swell = Math.sin((i / buf.length) * Math.PI);
      buf[i] = gust[i] * (0.4 + 0.6 * swell) + leaves[i] * 0.22 * swell;
    }
    return normalizeBuffer(applyEnvelope(buf, 0.45, 0.65), 0.72);
  },

  desert_breeze: (rand) => {
    const buf = new Float64Array(Math.floor(2.6 * SAMPLE_RATE));
    const mid = biquadFilter(
      generateNoise(buf.length, 'pink', rand),
      'bandpass',
      (t) => 330 + Math.sin((t / 2.6) * Math.PI) * 160,
      2.1,
    );
    const low = biquadFilter(generateNoise(buf.length, 'brown', rand), 'lowpass', 210, 0.65);
    mixInto(buf, mid, 0, 0.68);
    mixInto(buf, low, 0, 0.45);
    return normalizeBuffer(applyEnvelope(buf, 0.5, 0.7), 0.72);
  },

  paper_rustle: (rand) => {
    const buf = new Float64Array(Math.floor(2.0 * SAMPLE_RATE));
    const room = applyEnvelope(
      biquadFilter(generateNoise(buf.length, 'brown', rand), 'lowpass', 220, 0.6),
      0.15,
      0.3,
    );
    mixInto(buf, room, 0, 0.15);
    const turns = [
      [0.18, 2200, 1.8, 0.24, 0.85, 0.035],
      [0.88, 2600, 2.0, 0.22, 0.78, 0.03],
      [1.42, 1950, 1.7, 0.26, 0.65, 0.04],
    ];
    for (const [sec, freq, q, dur, gain, att] of turns) {
      mixInto(buf, makeShortFoley(rand, 'white', 'bandpass', freq, q, dur, att), Math.floor(sec * SAMPLE_RATE), gain);
    }
    return normalizeBuffer(buf, 0.75);
  },
};

fs.mkdirSync(OUT_DIR, { recursive: true });

let totalBytes = 0;
let seedCounter = 20261213;
for (const [id, builder] of Object.entries(SOUND_BUILDERS)) {
  seedCounter += 97;
  const samples = builder(createPrng(seedCounter));
  const wav = encodeWav16Mono(samples);
  const outPath = path.join(OUT_DIR, `${id}.wav`);
  fs.writeFileSync(outPath, wav);
  totalBytes += wav.byteLength;
  console.log(`Generated ${id}.wav (${(wav.byteLength / 1024).toFixed(1)} KB)`);
}
console.log(`Total 12 natural non-musical WAV files: ${(totalBytes / 1024).toFixed(1)} KB`);
