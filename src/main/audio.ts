import { readFile } from 'fs/promises';

/** Sinc zero crossings on each side of the resampling kernel. Higher is sharper but slower. */
const ZERO_CROSSINGS = 16;

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** Averages all channels into a single one. */
export function mixToMono(buffer: AudioBuffer): Float32Array {
  const mono = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c += 1) {
    const channel = buffer.getChannelData(c);
    for (let i = 0; i < mono.length; i += 1) {
      mono[i] += channel[i] / buffer.numberOfChannels;
    }
  }
  return mono;
}

/** Resamples using a Hann windowed sinc, low-passing when downsampling so nothing aliases. */
export function resample(
  samples: Float32Array,
  sourceRate: number,
  targetRate: number,
): Float32Array {
  if (sourceRate === targetRate) {
    return samples;
  }

  const divisor = gcd(sourceRate, targetRate);
  const up = targetRate / divisor;
  const down = sourceRate / divisor;
  const cutoff = Math.min(1, targetRate / sourceRate);
  const halfWidth = Math.ceil(ZERO_CROSSINGS / cutoff);
  const taps = halfWidth * 2;

  // The fractional offsets repeat every `up` samples, so each kernel is only computed once
  const kernels = new Float32Array(up * taps);
  for (let phase = 0; phase < up; phase += 1) {
    let sum = 0;
    for (let t = 0; t < taps; t += 1) {
      const distance = t - halfWidth + 1 - phase / up;
      const x = Math.PI * distance * cutoff;
      const sinc = x === 0 ? 1 : Math.sin(x) / x;
      const value = sinc * 0.5 * (1 + Math.cos((Math.PI * distance) / halfWidth));
      kernels[phase * taps + t] = value;
      sum += value;
    }
    for (let t = 0; t < taps; t += 1) {
      kernels[phase * taps + t] /= sum;
    }
  }

  const output = new Float32Array(Math.ceil((samples.length * up) / down));
  for (let i = 0; i < output.length; i += 1) {
    const position = i * down;
    const kernelStart = (position % up) * taps;
    const start = Math.floor(position / up) - halfWidth + 1;
    const last = Math.min(taps, samples.length - start);
    let value = 0;
    for (let t = Math.max(0, -start); t < last; t += 1) {
      value += samples[start + t] * kernels[kernelStart + t];
    }
    output[i] = value;
  }
  return output;
}

/**
 * Works around node-wav (used by audio-decode) reading the lowest 24-bit sample as +1 instead of -1,
 * which turns clipped audio into loud clicks. Raises those samples by one step, in place.
 * Walks chunks the same way node-wav does. Anything other than 24-bit PCM is left alone.
 */
export function fixClippedWavSamples(bytes: Uint8Array): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
    return;
  }

  let is24BitPcm = false;
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const type = tag(pos);
    const size = view.getUint32(pos + 4, true);
    const start = pos + 8;
    if (type === 'fmt ' && start + 16 <= bytes.length) {
      is24BitPcm = view.getUint16(start, true) === 1 && view.getUint16(start + 14, true) === 24;
    } else if (type === 'data') {
      const end = Math.min(start + size, bytes.length);
      for (let i = start; is24BitPcm && i + 2 < end; i += 3) {
        if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 0x80) {
          bytes[i] = 1;
        }
      }
      return;
    }
    pos = start + size;
  }
}

// The decoders are shared and stateful, so files have to be decoded one at a time
let decodeQueue: Promise<unknown> = Promise.resolve();

export function decodeAudioFile(absolutePath: string): Promise<AudioBuffer> {
  const decoded = decodeQueue.then(async () => {
    // hack to load it, issue with typescript loading
    // eslint-disable-next-line no-eval
    const module = await (eval(`import('audio-decode')`) as Promise<{
      default: (bytes: Uint8Array) => Promise<AudioBuffer>;
    }>);
    const bytes = new Uint8Array(await readFile(absolutePath));
    fixClippedWavSamples(bytes);
    return module.default(bytes);
  });
  decodeQueue = decoded.catch(() => undefined);
  return decoded;
}
