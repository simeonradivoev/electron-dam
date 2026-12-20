import {
  AutoProcessor,
  AutoTokenizer,
  ClapAudioModelWithProjection,
  ClapTextModelWithProjection,
  DeviceType,
  env,
} from '@huggingface/transformers';
import { measureTraits, SoundTraits } from './api/search/sound-traits';
import { decodeAudioFile, mixToMono, resample } from './audio';

/**
 * Runs CLAP in its own process, as decoding and embedding thousands of sounds would freeze the app.
 * Started by sound-model.ts.
 */

export type SoundWorkerRequest =
  | { type: 'load'; modelsDir: string; model: string; device: DeviceType }
  | { type: 'text'; text: string }
  | { type: 'file'; path: string }
  /** Only measures it, without the model */
  | { type: 'traits'; path: string };

export interface SoundWorkerResponse {
  id: number;
  vector?: Float32Array;
  traits?: SoundTraits;
  /** What sounds are processed on, once that is known */
  device?: string;
  error?: string;
}

const MAX_WINDOWS = 3;
/** What the model hears, so that measuring with and without it gives the same */
const SAMPLE_RATE = 48000;
const WINDOW_LENGTH = 10 * SAMPLE_RATE;

type Model = (inputs: object) => Promise<Record<string, { data: Float32Array }>>;
type Processor = ((audio: Float32Array) => Promise<object>) & {
  feature_extractor: { config: { sampling_rate: number; nb_max_samples: number } };
};
type Tokenizer = (texts: string[], options: object) => object;

let modelName: string;
let device: DeviceType;
let usedDevice: string | undefined;
let text: Promise<{ tokenizer: Tokenizer; model: Model }> | undefined;
let audio: Promise<{ processor: Processor; model: Model }> | undefined;

function loadText() {
  text ??= (async () => ({
    tokenizer: (await AutoTokenizer.from_pretrained(modelName)) as unknown as Tokenizer,
    model: (await ClapTextModelWithProjection.from_pretrained(modelName, {
      dtype: 'q8',
      device: 'cpu',
    })) as unknown as Model,
  }))();
  return text;
}

async function loadAudioModel() {
  try {
    const model = await ClapAudioModelWithProjection.from_pretrained(modelName, {
      dtype: 'fp32',
      device,
    });
    usedDevice = device;
    return model;
  } catch {
    // The device isn't available on every computer
    usedDevice = 'cpu';
    return ClapAudioModelWithProjection.from_pretrained(modelName, {
      dtype: 'fp32',
      device: 'cpu',
    });
  }
}

function loadAudio() {
  audio ??= (async () => ({
    processor: (await AutoProcessor.from_pretrained(modelName, {})) as unknown as Processor,
    model: (await loadAudioModel()) as unknown as Model,
  }))();
  return audio;
}

function normalize(vector: Float32Array) {
  const length = Math.hypot(...vector);
  return length > 0 ? vector.map((value) => value / length) : vector;
}

async function embedText(value: string) {
  const { tokenizer, model } = await loadText();
  const output = await model(tokenizer([value], { padding: true, truncation: true }));
  return normalize(output.text_embeds.data);
}

/** The model hears a fixed length, so long sounds are sampled at the start, middle and end */
function getWindows(samples: Float32Array, length: number) {
  if (samples.length <= length) {
    return [samples];
  }
  const count = Math.min(MAX_WINDOWS, Math.ceil(samples.length / length));
  return Array.from({ length: count }, (_, i) => {
    const start = Math.floor(((samples.length - length) * i) / (count - 1));
    return samples.slice(start, start + length);
  });
}

/** Otherwise the sound gets repeated, which makes very short ones hard to recognize */
function pad(samples: Float32Array, length: number) {
  if (samples.length >= length) {
    return samples;
  }
  const padded = new Float32Array(length);
  padded.set(samples);
  return padded;
}

async function readFile(path: string, sampleRate: number, length: number) {
  const buffer = await decodeAudioFile(path);
  if (buffer.length === 0) {
    throw new Error('No audio');
  }
  const samples = resample(mixToMono(buffer), buffer.sampleRate, sampleRate);
  const windows = getWindows(samples, length);
  return { windows, traits: measureTraits(windows, sampleRate, buffer.duration) };
}

async function embedFile(path: string) {
  const { processor, model } = await loadAudio();
  const { sampling_rate: sampleRate, nb_max_samples: length } = processor.feature_extractor.config;
  const { windows, traits } = await readFile(path, sampleRate, length);
  let total: Float32Array | undefined;
  // eslint-disable-next-line no-restricted-syntax
  for (const window of windows) {
    // eslint-disable-next-line no-await-in-loop
    const vector = normalize((await model(await processor(pad(window, length)))).audio_embeds.data);
    total = total ? total.map((value, i) => value + vector[i]) : vector;
  }
  return { vector: normalize(total!), traits };
}

async function handle(
  request: SoundWorkerRequest,
): Promise<Pick<SoundWorkerResponse, 'vector' | 'traits'>> {
  switch (request.type) {
    case 'load':
      env.localModelPath = request.modelsDir;
      env.allowRemoteModels = false;
      modelName = request.model;
      device = request.device;
      return {};
    case 'text':
      return { vector: await embedText(request.text) };
    case 'traits':
      return { traits: (await readFile(request.path, SAMPLE_RATE, WINDOW_LENGTH)).traits };
    default:
      return embedFile(request.path);
  }
}

process.parentPort.on('message', async ({ data }) => {
  const { id, request } = data as { id: number; request: SoundWorkerRequest };
  const response: SoundWorkerResponse = { id };
  try {
    Object.assign(response, await handle(request));
  } catch (error) {
    response.error = (error as Error).message;
  }
  response.device = usedDevice;
  process.parentPort.postMessage(response);
});
