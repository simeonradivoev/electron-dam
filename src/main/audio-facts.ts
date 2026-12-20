/* eslint-disable no-bitwise */
import { mixToMono } from './audio';

/** Measurements that let something without hearing judge a sound. All levels are in dBFS. */
export interface AudioFacts {
  durationSec: number;
  sampleRate: number;
  channels: number;
  peakDb: number;
  /** Average level between the first and last audible moment */
  rmsDb: number;
  /** Samples in runs of 3 or more at full scale, as normalizing alone also leaves single ones */
  clippedSamples: number;
  leadingSilenceSec: number;
  trailingSilenceSec: number;
  /** Time from first becoming audible until within 6 dB of the loudest moment */
  attackMs: number;
  /** Time from the loudest moment until it stays 20 dB below it */
  decayMs: number;
  /** Separate loud events, e.g. 3 for a three round burst */
  events: number;
  /** Spectral centroid, a low value is dark and a high one bright */
  brightnessHz: number;
  energyPercent: { below250Hz: number; from250HzTo4kHz: number; above4kHz: number };
  loop: { sampleJump: number; levelDifferenceDb: number; seamlessLikely: boolean };
  /** Loudness over time, each character is an equal slice and spans 60 dB up to the loudest slice */
  envelope: string;
  summary: string;
}

const FFT_SIZE = 2048;
const MAX_FFT_FRAMES = 200;
const ENVELOPE_LENGTH = 40;
const BLOCKS = ' ▁▂▃▄▅▆▇█';
const SILENCE_DB = -120;

const toDb = (value: number) =>
  value > 0 ? Math.max(20 * Math.log10(value), SILENCE_DB) : SILENCE_DB;
const round = (value: number, digits: number) => Number(value.toFixed(digits));

function rms(samples: Float32Array, start: number, end: number) {
  let sum = 0;
  for (let i = start; i < end; i += 1) {
    sum += samples[i] * samples[i];
  }
  return end > start ? Math.sqrt(sum / (end - start)) : 0;
}

/** In place radix-2 FFT */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    for (let k = 0; k < half; k += 1) {
      const angle = (-2 * Math.PI * k) / size;
      const wr = Math.cos(angle);
      const wi = Math.sin(angle);
      for (let i = k; i < n; i += size) {
        const j = i + half;
        const tr = re[j] * wr - im[j] * wi;
        const ti = re[j] * wi + im[j] * wr;
        re[j] = re[i] - tr;
        im[j] = im[i] - ti;
        re[i] += tr;
        im[i] += ti;
      }
    }
  }
}

/** The energy of each frequency up to half of the sample rate, without the constant part */
export function getPowerSpectrum(samples: Float32Array, start: number, end: number) {
  const power = new Float64Array(FFT_SIZE / 2);
  const span = Math.max(0, end - start - FFT_SIZE);
  const frames = Math.min(MAX_FFT_FRAMES, Math.floor(span / (FFT_SIZE / 2)) + 1);
  for (let f = 0; f < frames; f += 1) {
    const offset = start + (frames > 1 ? Math.floor((span * f) / (frames - 1)) : 0);
    const length = Math.min(FFT_SIZE, end - offset);
    const re = new Float64Array(FFT_SIZE);
    const im = new Float64Array(FFT_SIZE);
    for (let i = 0; i < length; i += 1) {
      re[i] = samples[offset + i] * 0.5 * (1 - Math.cos((2 * Math.PI * (i + 0.5)) / length));
    }
    fft(re, im);
    for (let i = 1; i < power.length; i += 1) {
      power[i] += re[i] * re[i] + im[i] * im[i];
    }
  }
  return power;
}

function measureSpectrum(samples: Float32Array, start: number, end: number, sampleRate: number) {
  const power = getPowerSpectrum(samples, start, end);
  let total = 0;
  let weighted = 0;
  let low = 0;
  let high = 0;
  power.forEach((value, i) => {
    const frequency = (i * sampleRate) / FFT_SIZE;
    total += value;
    weighted += value * frequency;
    if (frequency < 250) {
      low += value;
    } else if (frequency > 4000) {
      high += value;
    }
  });
  if (total === 0) {
    return { centroid: 0, low: 0, mid: 0, high: 0 };
  }
  return {
    centroid: weighted / total,
    low: low / total,
    mid: (total - low - high) / total,
    high: high / total,
  };
}

/** Counts rises of at least 12 dB above the preceding dip */
function countEvents(envelope: Float32Array, loudest: number) {
  let events = 0;
  let armed = true;
  envelope.forEach((level) => {
    if (armed && level > loudest * 0.5) {
      events += 1;
      armed = false;
    } else if (level < loudest * 0.125) {
      armed = true;
    }
  });
  return events;
}

/** Largest change between neighbouring samples */
function largestStep(samples: Float32Array, start: number, end: number) {
  let largest = 0;
  for (let i = start + 1; i < end; i += 1) {
    largest = Math.max(largest, Math.abs(samples[i] - samples[i - 1]));
  }
  return largest;
}

function lastIndexAbove(envelope: Float32Array, limit: number) {
  let index = envelope.length - 1;
  while (index >= 0 && envelope[index] <= limit) {
    index -= 1;
  }
  return index;
}

function drawEnvelope(samples: Float32Array) {
  const levels = Array.from({ length: ENVELOPE_LENGTH }, (_, i) =>
    toDb(
      rms(
        samples,
        Math.floor((i * samples.length) / ENVELOPE_LENGTH),
        Math.floor(((i + 1) * samples.length) / ENVELOPE_LENGTH),
      ),
    ),
  );
  const loudest = levels.reduce((a, b) => Math.max(a, b), SILENCE_DB);
  return levels
    .map((level) => {
      const height = level <= SILENCE_DB ? 0 : Math.max(0, 1 + (level - loudest) / 60);
      return BLOCKS[Math.round(height * (BLOCKS.length - 1))];
    })
    .join('');
}

/** Picks the word of the first step the value is below */
function describe(value: number, steps: [limit: number, word: string][], otherwise: string) {
  return steps.find(([limit]) => value < limit)?.[1] ?? otherwise;
}

function summarize(facts: Omit<AudioFacts, 'summary'>) {
  const length: [number, string][] = [
    [0.5, 'very short'],
    [2, 'short'],
    [10, 'medium length'],
  ];
  const attack: [number, string][] = [
    [20, 'sharp attack'],
    [120, 'quick attack'],
  ];
  const decay: [number, string][] = [
    [100, 'abrupt end'],
    [500, 'quick decay'],
  ];
  const tone: [number, string][] = [
    [500, 'dark'],
    [2500, 'balanced tone'],
  ];
  const level: [number, string][] = [
    [-35, 'quiet'],
    [-18, 'moderate level'],
  ];
  return [
    describe(facts.durationSec, length, 'long'),
    describe(facts.attackMs, attack, 'gradual attack'),
    describe(facts.decayMs, decay, 'long tail or sustained'),
    describe(facts.brightnessHz, tone, 'bright'),
    describe(facts.rmsDb, level, 'loud'),
    facts.events > 1 ? `${facts.events} separate events` : 'single event',
    ...(facts.loop.seamlessLikely ? ['likely loops seamlessly'] : []),
    ...(facts.clippedSamples > 10 ? ['clipped'] : []),
  ].join(', ');
}

export function measureAudio(buffer: AudioBuffer): AudioFacts {
  const { sampleRate, numberOfChannels } = buffer;
  const mono = mixToMono(buffer);

  let peak = 0;
  let clippedSamples = 0;
  for (let c = 0; c < numberOfChannels; c += 1) {
    const channel = buffer.getChannelData(c);
    let run = 0;
    for (let i = 0; i < channel.length; i += 1) {
      const level = Math.abs(channel[i]);
      peak = Math.max(peak, level);
      run = level >= 0.999 ? run + 1 : 0;
      if (run >= 3) {
        clippedSamples += run === 3 ? 3 : 1;
      }
    }
  }

  const block = Math.max(1, Math.round(sampleRate * 0.005));
  const envelope = new Float32Array(Math.ceil(mono.length / block)).map((_, i) =>
    rms(mono, i * block, Math.min((i + 1) * block, mono.length)),
  );
  let loudestBlock = 0;
  envelope.forEach((level, i) => {
    if (level > envelope[loudestBlock]) {
      loudestBlock = i;
    }
  });
  const loudest = envelope[loudestBlock] ?? 0;

  // Audible is anything within 50 dB of the loudest moment
  const audible = Math.max(loudest / 316, 0.00003);
  const first = envelope.findIndex((level) => level > audible);
  const last = lastIndexAbove(envelope, audible);
  const isSilent = first < 0;
  const start = isSilent ? 0 : first * block;
  const end = isSilent ? 0 : Math.min((last + 1) * block, mono.length);
  const decayEnd = lastIndexAbove(envelope, loudest / 10);
  const attackEnd = envelope.findIndex((level) => level >= loudest / 2);
  const blocksToMs = (blocks: number) => round((blocks * block * 1000) / sampleRate, 0);
  const spectrum = measureSpectrum(mono, start, end, sampleRate);

  const edge = Math.min(Math.round(sampleRate * 0.05), mono.length);
  const startDb = toDb(rms(mono, 0, edge));
  const endDb = toDb(rms(mono, mono.length - edge, mono.length));
  const sampleJump = mono.length > 0 ? Math.abs(mono[0] - mono[mono.length - 1]) : 0;
  // A jump at the seam only clicks when it's bigger than what the sound does anyway
  const usualJump = Math.max(
    largestStep(mono, 0, edge),
    largestStep(mono, mono.length - edge, mono.length),
  );
  const rmsDb = toDb(rms(mono, start, end));
  const durationSec = mono.length / sampleRate;

  const facts: Omit<AudioFacts, 'summary'> = {
    durationSec: round(durationSec, 3),
    sampleRate,
    channels: numberOfChannels,
    peakDb: round(toDb(peak), 1),
    rmsDb: round(rmsDb, 1),
    clippedSamples,
    leadingSilenceSec: round(isSilent ? durationSec : start / sampleRate, 3),
    trailingSilenceSec: round((mono.length - end) / sampleRate, 3),
    attackMs: isSilent ? 0 : blocksToMs(attackEnd - first),
    decayMs: isSilent ? 0 : blocksToMs(decayEnd - loudestBlock),
    events: isSilent ? 0 : countEvents(envelope, loudest),
    brightnessHz: round(spectrum.centroid, 0),
    energyPercent: {
      below250Hz: round(spectrum.low * 100, 0),
      from250HzTo4kHz: round(spectrum.mid * 100, 0),
      above4kHz: round(spectrum.high * 100, 0),
    },
    loop: {
      sampleJump: round(sampleJump, 3),
      levelDifferenceDb: round(Math.abs(startDb - endDb), 1),
      seamlessLikely:
        durationSec >= 1 &&
        sampleJump <= Math.max(usualJump * 1.5, 0.01) &&
        Math.abs(startDb - endDb) < 4 &&
        Math.min(startDb, endDb) > rmsDb - 12,
    },
    envelope: drawEnvelope(mono),
  };

  return { ...facts, summary: isSilent ? 'silent' : summarize(facts) };
}
