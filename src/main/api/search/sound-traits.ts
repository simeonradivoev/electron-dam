import { getPowerSpectrum } from '../../audio-facts';

/** What can be measured of a sound, to compare sounds by more than what the model hears */
export interface SoundTraits {
  seconds: number;
  /** Spectral centroid in octaves */
  brightness: number;
  /** From tonal to noisy, the logarithm of the spectral flatness */
  noisiness: number;
  /** The logarithm of how much of the energy is in each band */
  tone: number[];
}

const BAND_EDGES = [0, 100, 200, 400, 800, 1600, 3200, 6400, 11025];
const MIN_SECONDS = 0.02;
const MIN_BRIGHTNESS_HZ = 30;

/** The median difference between two sounds of a real library, so that all traits count alike */
const TYPICAL_DIFFERENCE = { seconds: 1.57, brightness: 1.61, noisiness: 0.93, tone: 1.41 };
/** So that one very different trait doesn't hide everything else */
const MAX_DIFFERENCE = 4;

// Adding 0 turns -0 into 0, which is what gets stored
const round = (value: number) => Number(value.toFixed(3)) + 0;

/** The windows are parts of the sound, all with the same sample rate */
export function measureTraits(
  windows: Float32Array[],
  sampleRate: number,
  seconds: number,
): SoundTraits | undefined {
  const spectra = windows.map((window) => getPowerSpectrum(window, 0, window.length));
  const size = spectra[0]?.length ?? 0;
  const toHz = sampleRate / 2 / size;
  const count = Math.min(size, Math.ceil(BAND_EDGES[BAND_EDGES.length - 1] / toHz));
  const power = Array.from({ length: count }, (_, i) =>
    spectra.reduce((sum, spectrum) => sum + spectrum[i], 0),
  );
  const total = power.reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) {
    return undefined;
  }
  const shares = power.map((value) => value / total);
  const centroid = shares.reduce((sum, share, i) => sum + share * i * toHz, 0);
  const logMean = shares.reduce((sum, share) => sum + Math.log10(share + 1e-12), 0) / count;
  const bands = new Array<number>(BAND_EDGES.length - 1).fill(0);
  shares.forEach((share, i) => {
    const band = BAND_EDGES.findIndex((edge) => i * toHz < edge) - 1;
    if (band >= 0) {
      bands[band] += share;
    }
  });
  return {
    seconds: round(seconds),
    brightness: round(Math.log2(Math.max(MIN_BRIGHTNESS_HZ, centroid))),
    noisiness: round(logMean - Math.log10(1 / count)),
    tone: bands.map((share) => round(Math.log10(share + 1e-6))),
  };
}

/** 0 for the same traits, and about 4 for two unrelated sounds */
export function getTraitDistance(a: SoundTraits, b: SoundTraits) {
  const length = (traits: SoundTraits) => Math.log(Math.max(traits.seconds, MIN_SECONDS));
  const toneError = a.tone.reduce((sum, value, i) => sum + (value - b.tone[i]) ** 2, 0);
  return [
    Math.abs(length(a) - length(b)) / TYPICAL_DIFFERENCE.seconds,
    Math.abs(a.brightness - b.brightness) / TYPICAL_DIFFERENCE.brightness,
    Math.abs(a.noisiness - b.noisiness) / TYPICAL_DIFFERENCE.noisiness,
    Math.sqrt(toneError / a.tone.length) / TYPICAL_DIFFERENCE.tone,
  ].reduce((sum, difference) => sum + Math.min(difference, MAX_DIFFERENCE), 0);
}
