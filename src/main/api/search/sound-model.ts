import { createHash } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import { mkdir, rename, rm, stat } from 'fs/promises';
import { constants, setPriority } from 'os';
import path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import type { ReadableStream } from 'stream/web';
import { app, UtilityProcess, utilityProcess } from 'electron';
import log from 'electron-log/main';
import type { SoundWorkerRequest, SoundWorkerResponse } from '../../sound-worker';

/** The model that matches sounds with text. Changing it requires all sounds to be indexed again. */
export const soundModel = {
  name: 'Xenova/larger_clap_general',
  revision: 'd78c3994912c441f0151a5cc44d86f6b7bf4c861',
  dimensions: 512,
  files: [
    ['config.json', 587, 'b8c3a259af1c9eee98570630d81881974a368364886678d9c6b04c6d15874837'],
    [
      'preprocessor_config.json',
      541,
      '9739f58296aa6f9ac18008fd0150fb2649bc554985fbde86d0a4041c882ac753',
    ],
    [
      'special_tokens_map.json',
      964,
      '8c785abebea9ae3257b61681b4e6fd8365ceafde980c21970d001e834cf10835',
    ],
    ['tokenizer.json', 2108774, 'dc239041d98de27ffc3975473a1a23e3db4c937b23c138c38bbc66588bd247e5'],
    [
      'tokenizer_config.json',
      1392,
      '2c964a338683aec3695ea37687271e75b40905233f5d2a5bbb9be8cb40c4d0a0',
    ],
    [
      'onnx/audio_model.onnx',
      281749092,
      '6192254e7f5c9a921dfd095105216c31ef70f508f910f3b926b7fc373b41f770',
    ],
    [
      'onnx/text_model_quantized.onnx',
      126603263,
      '045614ce697750cf8876cb965ebfad3ef2d0ae7900dda897d7569f7be86521cd',
    ],
  ] as [file: string, size: number, sha256: string][],
};

export const soundModelBytes = soundModel.files.reduce((sum, [, size]) => sum + size, 0);

const IDLE_STOP_MS = 5 * 60 * 1000;

function getModelsDir() {
  return path.join(app.getPath('userData'), 'models');
}

/** Files in here are deleted together with the model */
export function getModelFile(file: string) {
  return path.join(getModelsDir(), soundModel.name, file);
}

/** Files are only moved into place once they're complete, so their size is enough to check */
async function isFileReady(file: string, size: number) {
  const stats = await stat(getModelFile(file)).catch(() => undefined);
  return stats?.size === size;
}

export async function isSoundModelReady() {
  const ready = await Promise.all(soundModel.files.map(([file, size]) => isFileReady(file, size)));
  return ready.every((r) => r);
}

export async function deleteSoundModel() {
  await rm(path.join(getModelsDir(), soundModel.name), { recursive: true, force: true });
}

async function hashFile(filePath: string) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
}

export async function downloadSoundModel(signal: AbortSignal, progress: (bytes: number) => void) {
  let done = 0;
  const report = (received: number) => progress(done + received);
  // eslint-disable-next-line no-restricted-syntax
  for (const [file, size, sha256] of soundModel.files) {
    /* eslint-disable no-await-in-loop */
    if (!(await isFileReady(file, size))) {
      const destination = getModelFile(file);
      const partial = `${destination}.part`;
      await mkdir(path.dirname(destination), { recursive: true });
      try {
        const response = await fetch(
          `https://huggingface.co/${soundModel.name}/resolve/${soundModel.revision}/${file}`,
          { signal },
        );
        if (!response.ok || !response.body) {
          throw new Error(`Could not download ${file}: ${response.status}`);
        }
        let received = 0;
        const counter = new Transform({
          transform: (chunk, encoding, callback) => {
            received += chunk.length;
            report(received);
            callback(null, chunk);
          },
        });
        await pipeline(
          Readable.fromWeb(response.body as ReadableStream),
          counter,
          createWriteStream(partial),
          { signal },
        );
        if ((await hashFile(partial)) !== sha256) {
          throw new Error(`The download of ${file} is damaged`);
        }
        await rename(partial, destination);
      } finally {
        await rm(partial, { force: true });
      }
    }
    done += size;
    report(0);
    /* eslint-enable no-await-in-loop */
  }
}

/** The process ended before it could answer */
export class SoundWorkerStopped extends Error {}

interface PendingRequest {
  target: UtilityProcess;
  resolve: (response: SoundWorkerResponse) => void;
  reject: (error: Error) => void;
}

let worker: UtilityProcess | undefined;
let usedDevice: string | undefined;
let idleTimer: NodeJS.Timeout | undefined;
let nextId = 0;
const pending = new Map<number, PendingRequest>();

export function getSoundWorkerPid() {
  return worker?.pid;
}

export function getSoundDevice() {
  return worker && usedDevice;
}

export function stopSoundWorker() {
  clearTimeout(idleTimer);
  worker?.kill();
  worker = undefined;
}

function send(target: UtilityProcess, message: SoundWorkerRequest) {
  const id = nextId;
  nextId += 1;
  // The process holds on to a lot of memory, so it shouldn't outlive its use for long
  clearTimeout(idleTimer);
  return new Promise<SoundWorkerResponse>((resolve, reject) => {
    pending.set(id, { target, resolve, reject });
    target.postMessage({ id, request: message });
  }).finally(() => {
    if (pending.size === 0 && worker === target) {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(stopSoundWorker, IDLE_STOP_MS);
    }
  });
}

function startWorker(device: string) {
  const started = utilityProcess.fork(path.join(__dirname, 'sound-worker.js'), [], {
    serviceName: 'Sound Search',
    stdio: 'ignore',
  });
  started.on('message', (response: SoundWorkerResponse) => {
    const { id, device: used, error } = response;
    usedDevice = used ?? usedDevice;
    const answered = pending.get(id);
    pending.delete(id);
    if (error !== undefined) {
      answered?.reject(new Error(error));
    } else {
      answered?.resolve(response);
    }
  });
  started.on('exit', (code) => {
    log.log(`Sound search process exited with ${code}`);
    Array.from(pending)
      .filter(([, { target }]) => target === started)
      .forEach(([id, { reject }]) => {
        pending.delete(id);
        reject(new SoundWorkerStopped('Sound search process stopped'));
      });
    if (worker === started) {
      worker = undefined;
    }
  });
  started.on('spawn', () => {
    // It runs for a long time, so anything else on the computer should come first
    try {
      setPriority(started.pid!, constants.priority.PRIORITY_BELOW_NORMAL);
    } catch (error) {
      log.warn('Could not lower priority of sound search', error);
    }
  });
  send(started, {
    type: 'load',
    modelsDir: getModelsDir(),
    model: soundModel.name,
    device: device as never,
  }).catch((error) => log.error('Could not start sound search', error));
  return started;
}

async function request(device: string, message: SoundWorkerRequest) {
  worker ??= startWorker(device);
  return send(worker, message);
}

async function requestVector(device: string, message: SoundWorkerRequest) {
  const { vector, traits } = await request(device, message);
  if (!vector) {
    throw new Error('The sound model returned nothing');
  }
  return { vector, traits };
}

export async function embedSoundText(device: string, text: string) {
  return (await requestVector(device, { type: 'text', text })).vector;
}

export function embedSoundFile(device: string, filePath: string) {
  return requestVector(device, { type: 'file', path: filePath });
}

/** Undefined if there is nothing to measure */
export async function measureSoundFile(device: string, filePath: string) {
  return (await request(device, { type: 'traits', path: filePath })).traits;
}
