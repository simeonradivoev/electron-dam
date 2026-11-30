import {
  AutoProcessor,
  AutoTokenizer,
  ClapAudioModelWithProjection,
  ClapTextModelWithProjection,
  DeviceType,
  env,
} from '@huggingface/transformers';
import { decodeAudioFile, mixToMono, resample } from './audio';

/**
 * Runs CLAP in its own process, as decoding and embedding thousands of sounds would freeze the app.
 * Started by sound-model.ts.
 */

export type SoundWorkerRequest =
  | { type: 'load'; modelsDir: string; model: string; device: DeviceType }
  | { type: 'text'; text: string }
  | { type: 'file'; path: string };

export interface SoundWorkerResponse {
  id: number;
  vector?: Float32Array;
  /** What sounds are processed on, once that is known */
  device?: string;
  error?: string;
}

const MAX_WINDOWS = 3;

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
    // Otherwise the sound gets repeated, which makes very short ones hard to recognize
    const padded = new Float32Array(length);
    padded.set(samples);
    return [padded];
  }
  const count = Math.min(MAX_WINDOWS, Math.ceil(samples.length / length));
  return Array.from({ length: count }, (_, i) => {
    const start = Math.floor(((samples.length - length) * i) / (count - 1));
    return samples.slice(start, start + length);
  });
}

async function embedFile(path: string) {
  const { processor, model } = await loadAudio();
  const { sampling_rate: sampleRate, nb_max_samples: length } = processor.feature_extractor.config;
  const buffer = await decodeAudioFile(path);
  if (buffer.length === 0) {
    throw new Error('No audio');
  }
  const samples = resample(mixToMono(buffer), buffer.sampleRate, sampleRate);

  let total: Float32Array | undefined;
  // eslint-disable-next-line no-restricted-syntax
  for (const window of getWindows(samples, length)) {
    // eslint-disable-next-line no-await-in-loop
    const vector = normalize((await model(await processor(window))).audio_embeds.data);
    total = total ? total.map((value, i) => value + vector[i]) : vector;
  }
  return normalize(total!);
}

async function handle(request: SoundWorkerRequest) {
  switch (request.type) {
    case 'load':
      env.localModelPath = request.modelsDir;
      env.allowRemoteModels = false;
      modelName = request.model;
      device = request.device;
      return undefined;
    case 'text':
      return embedText(request.text);
    default:
      return embedFile(request.path);
  }
}

process.parentPort.on('message', async ({ data }) => {
  const { id, request } = data as { id: number; request: SoundWorkerRequest };
  const response: SoundWorkerResponse = { id };
  try {
    response.vector = await handle(request);
  } catch (error) {
    response.error = (error as Error).message;
  }
  response.device = usedDevice;
  process.parentPort.postMessage(response);
});
