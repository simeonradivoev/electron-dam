/* eslint-disable no-await-in-loop, no-restricted-syntax */
import { execFile } from 'child_process';
import { rm } from 'fs/promises';
import { totalmem } from 'os';
import { normalize } from 'path';
import { promisify } from 'util';
import { app } from 'electron';
import log from 'electron-log/main';
import Store from 'electron-store';
import { FileType, MainIpcGetter, StoreSchema } from '../../../shared/constants';
import { addTask } from '../../managers/task-manager';
import { FilePath } from '../../util';
import { pathStat } from '../file-system-api';
import { getSetting } from '../settings';
import { getAllEntries, getEntry } from './Orama';
import getAlternatesKey from './alternates';
import { SoundEntry, SoundIndex, StoredSound } from './sound-index';
import SoundLabels from './sound-labels';
import {
  deleteSoundModel,
  downloadSoundModel,
  embedSoundFile,
  embedSoundText,
  getSoundDevice,
  getSoundWorkerPid,
  isSoundModelReady,
  soundModel,
  soundModelBytes,
  SoundWorkerStopped,
  stopSoundWorker,
} from './sound-model';
import { SoundContext } from './sound-tags';

const SAVE_INTERVAL = 250;
const MAX_CRASHES_IN_A_ROW = 3;
const DETAIL_INTERVAL_MS = 1000;
const GPU_INTERVAL_MS = 2000;
const STOP_REASON = 'Project closed';

interface SoundProject {
  index: SoundIndex;
  embedText: (query: string) => Promise<Float32Array>;
  embedFile: (path: string) => Promise<Float32Array>;
  projectDir: string;
  labels: SoundLabels;
  loaded: Promise<void>;
}

let current: SoundProject | undefined;

const execFileAsync = promisify(execFile);

let gpu: { time: number; value: Promise<SoundSearchResources['gpu']> } | undefined;
let gpuUnavailable = false;

/** Only Nvidia has something to ask that's always there */
async function queryGpu(): Promise<SoundSearchResources['gpu']> {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      [
        '--query-gpu=name,utilization.gpu,memory.used,memory.total',
        '--format=csv,noheader,nounits',
      ],
      { timeout: 2000, windowsHide: true },
    );
    const [name, percent, used, total] = stdout
      .split('\n')[0]
      .split(',')
      .map((v) => v.trim());
    const mb = 1024 * 1024;
    return {
      name,
      percent: Number(percent),
      memoryBytes: Number(used) * mb,
      totalMemoryBytes: Number(total) * mb,
    };
  } catch {
    gpuUnavailable = true;
    return undefined;
  }
}

function getGpu() {
  if (gpuUnavailable) {
    return Promise.resolve(undefined);
  }
  if (!gpu || Date.now() - gpu.time > GPU_INTERVAL_MS) {
    gpu = { time: Date.now(), value: queryGpu() };
  }
  return gpu.value;
}

async function getResources(): Promise<SoundSearchResources | undefined> {
  const pid = getSoundWorkerPid();
  const metrics = pid ? app.getAppMetrics().find((m) => m.pid === pid) : undefined;
  if (!metrics) {
    return undefined;
  }
  const device = getSoundDevice();
  return {
    cpuPercent: metrics.cpu.percentCPUUsage,
    memoryBytes: metrics.memory.workingSetSize * 1024,
    totalMemoryBytes: totalmem(),
    device,
    gpu: device && device !== 'cpu' ? await getGpu() : undefined,
  };
}

function formatTime(seconds: number) {
  if (seconds < 60) {
    return 'under a minute left';
  }
  const minutes = Math.round(seconds / 60);
  return minutes < 60
    ? `${minutes} min left`
    : `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}

/** Undefined when nothing was indexed yet */
export async function searchSounds(query: string, limit: number) {
  if (!current || current.index.size === 0 || !(await isSoundModelReady())) {
    return undefined;
  }
  try {
    return current.index.query(await current.embedText(query), limit);
  } catch (error) {
    log.error('Could not search sounds', error);
    return undefined;
  }
}

/** Undefined when nothing was indexed yet */
export async function findSimilarSounds(entry: SearchEntrySchema, limit: number) {
  if (!current || current.index.size === 0) {
    return undefined;
  }
  const { index, projectDir, embedFile } = current;
  const key = getAlternatesKey(entry);
  let vector = index.getVector(key);
  if (!vector) {
    if (!(await isSoundModelReady())) {
      return undefined;
    }
    vector = await embedFile(new FilePath(projectDir, entry.path).absolute);
  }
  return index
    .query(vector, limit + 1)
    .filter((sound) => sound.key !== key)
    .slice(0, limit);
}

/** Undefined if the model isn't downloaded. Throws if the file can't be read. */
export async function tagSound(file: FilePath, context: SoundContext) {
  const project = current;
  if (project?.projectDir !== file.projectDir || !(await isSoundModelReady())) {
    return undefined;
  }
  await project.loaded;
  const tag = async () => {
    const key = getAlternatesKey({ path: file.path, fileType: FileType.Audio });
    const vector = project.index.getVector(key) ?? (await project.embedFile(file.absolute));
    return project.labels.getTags(vector, context);
  };
  return tag().catch((error) => {
    // It also stops when the user pauses indexing, which has nothing to do with this
    if (error instanceof SoundWorkerStopped) {
      return tag();
    }
    throw error;
  });
}

/** One file for every sound, no matter how many formats it comes in */
function getSounds() {
  const sounds = new Map<string, string>();
  getAllEntries().forEach((entry) => {
    const key = getAlternatesKey(entry);
    if (entry.fileType === FileType.Audio && !entry.isVirtual && !sounds.has(key)) {
      sounds.set(key, entry.path);
    }
  });
  return sounds;
}

/** The sounds of the open project that have a vector, one for every sound however many formats */
export async function getSoundVectors(projectDir: string) {
  const project = current;
  if (project?.projectDir !== projectDir) {
    return [];
  }
  await project.loaded;
  return project.index
    .getEntries()
    .filter((entry): entry is typeof entry & { vector: Float32Array } => !!entry.vector);
}

export function getSoundCounts() {
  return { indexed: current?.index.size ?? 0, total: getSounds().size };
}

export function InitializeSoundApi(
  api: MainIpcGetter,
  store: Store<StoreSchema>,
  projectDir: string,
) {
  const index = new SoundIndex(projectDir, soundModel.name, soundModel.dimensions);
  const loaded = index.load();
  const getDevice = () => getSetting(store, 'embeddingDevice');
  const embedText = (query: string) => embedSoundText(getDevice(), query);
  const labels = new SoundLabels(embedText, index);
  const project: SoundProject = {
    index,
    projectDir,
    labels,
    loaded,
    embedText,
    embedFile: (path) => embedSoundFile(getDevice(), path),
  };
  current = project;

  let abort: AbortController | undefined;
  let runSignal: AbortSignal | undefined;
  let running: Promise<void> | undefined;
  let run:
    | {
        phase: 'downloading' | 'indexing';
        downloadedBytes: number;
        started: number;
        done: number;
        total: number;
        currentPath?: string;
      }
    | undefined;

  function getSpeed() {
    if (run?.phase !== 'indexing' || run.done === 0) {
      return undefined;
    }
    const soundsPerSecond = run.done / ((Date.now() - run.started) / 1000);
    return { soundsPerSecond, secondsLeft: (run.total - run.done) / soundsPerSecond };
  }

  /** What's shown in the task */
  async function describe() {
    const resources = await getResources();
    const speed = getSpeed();
    const parts: string[] = [];
    if (run) {
      parts.push(`${run.done.toLocaleString()} of ${run.total.toLocaleString()} sounds`);
    }
    if (speed) {
      parts.push(`${speed.soundsPerSecond.toFixed(1)} per second`, formatTime(speed.secondsLeft));
    }
    if (resources) {
      const memory = (resources.memoryBytes / 1024 ** 3).toFixed(1);
      parts.push(`CPU ${Math.round(resources.cpuPercent)}%`, `${memory} GB memory`);
      if (resources.gpu) {
        parts.push(`GPU ${resources.gpu.percent}%`);
      }
    }
    return parts.join(' · ');
  }

  async function findOutdated(signal: AbortSignal) {
    const sounds = getSounds();
    if (sounds.size > 0) {
      index.retain(new Set(sounds.keys()));
    }
    const outdated: SoundEntry[] = [];
    for (const [key, path] of sounds) {
      signal.throwIfAborted();
      const stats = await pathStat(new FilePath(projectDir, path)).catch(() => undefined);
      if (stats) {
        const entry = { key, path, size: stats.size, mtimeMs: stats.mtimeMs };
        if (!index.isCurrent(entry)) {
          outdated.push(entry);
        }
      }
    }
    return outdated;
  }

  /** Without a vector if it failed. A crash is tried again once, as it may not be its fault. */
  async function embedOrCrash(
    entry: SoundEntry,
    signal: AbortSignal,
  ): Promise<{ vector?: Float32Array; error?: string; crashed?: boolean }> {
    let message = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return { vector: await project.embedFile(new FilePath(projectDir, entry.path).absolute) };
      } catch (error) {
        signal.throwIfAborted();
        message = (error as Error).message;
        log.warn(`Could not index sound ${entry.path}: ${message}`);
        if (!(error instanceof SoundWorkerStopped)) {
          return { error: message };
        }
      }
    }
    return { error: message, crashed: true };
  }

  async function indexSounds(signal: AbortSignal, progress: ProgressReporter) {
    const outdated = await findOutdated(signal);
    run = {
      phase: 'indexing',
      downloadedBytes: soundModelBytes,
      started: Date.now(),
      done: 0,
      total: outdated.length,
    };
    if (outdated.length === 0) {
      return;
    }

    let crashes = 0;
    let lastDetail = 0;
    // Aborting should free the resources right away instead of finishing the current sound
    signal.addEventListener('abort', stopSoundWorker, { once: true });
    try {
      for (const entry of outdated) {
        signal.throwIfAborted();
        run.currentPath = entry.path;
        const { vector, error, crashed } = await embedOrCrash(entry, signal);
        crashes = crashed ? crashes + 1 : 0;
        if (crashes >= MAX_CRASHES_IN_A_ROW) {
          throw new Error('Sound search keeps crashing. Try another Embedding Device.');
        }
        index.set({ ...entry, error }, vector);
        run.done += 1;
        if (Date.now() - lastDetail > DETAIL_INTERVAL_MS) {
          lastDetail = Date.now();
          progress(run.done / run.total, await describe());
        }
        if (run.done % SAVE_INTERVAL === 0) {
          await index.save();
        }
      }
    } finally {
      signal.removeEventListener('abort', stopSoundWorker);
      await index.save();
    }
  }

  async function download(signal: AbortSignal, progress: ProgressReporter) {
    run = { phase: 'downloading', downloadedBytes: 0, started: Date.now(), done: 0, total: 0 };
    const toMb = (bytes: number) => Math.round(bytes / 1024 ** 2);
    await downloadSoundModel(signal, (bytes) => {
      run!.downloadedBytes = bytes;
      progress(
        bytes / soundModelBytes,
        `Downloading model, ${toMb(bytes)} of ${toMb(soundModelBytes)} MB`,
      );
    });
  }

  function start() {
    if (running) {
      return;
    }
    const controller = new AbortController();
    abort = controller;
    let entered = false;
    let finished: () => void;
    running = new Promise<void>((resolve) => {
      finished = resolve;
    });

    addTask(
      'Indexing Sounds',
      async (signal, progress) => {
        entered = true;
        runSignal = signal;
        try {
          await loaded;
          if (!(await isSoundModelReady())) {
            await download(signal, progress);
          }
          await indexSounds(signal, progress);
        } catch (error) {
          // The user cancelled it, either here or in the list of tasks
          if (signal.aborted && controller.signal.reason !== STOP_REASON) {
            store.set('soundSearch', 'paused');
          }
          throw signal.aborted ? new DOMException('Cancelled', 'AbortError') : error;
        } finally {
          run = undefined;
          running = undefined;
          finished();
        }
      },
      { icon: 'volume-up', signal: controller.signal },
    ).catch((error) => {
      if (!controller.signal.aborted && error?.name !== 'AbortError') {
        log.error('Could not index sounds', error);
      }
      if (!entered) {
        running = undefined;
        finished();
      }
    });
  }

  async function stop(reason?: string) {
    abort?.abort(reason);
    await running;
  }

  api.startSoundSearch = async () => {
    if (runSignal?.aborted) {
      await running;
    }
    store.set('soundSearch', 'on');
    start();
  };
  api.stopSoundSearch = () => stop();
  api.deleteSoundSearch = async () => {
    await stop();
    stopSoundWorker();
    store.set('soundSearch', 'off');
    index.retain(new Set());
    await rm(index.filePath, { force: true });
    await deleteSoundModel();
  };
  api.getSoundSearchStatus = async () => {
    await loaded;
    const [modelReady, indexBytes, resources] = await Promise.all([
      isSoundModelReady(),
      index.getFileSize(),
      getResources(),
    ]);
    return {
      state: store.get('soundSearch'),
      phase: run?.phase,
      currentPath: run?.currentPath,
      ...getSoundCounts(),
      failed: index.failedCount,
      ...getSpeed(),
      downloadedBytes: run?.phase === 'downloading' ? run.downloadedBytes : undefined,
      modelReady,
      modelBytes: soundModelBytes,
      indexBytes,
      resources,
    };
  };

  const describeSound = (entry: StoredSound): IndexedSound => ({
    path: entry.path,
    labels: entry.vector && labels.getHeard(entry.vector),
    failed: entry.failed,
    error: entry.error,
  });
  api.getIndexedSound = async (file) => {
    await loaded;
    const asset = getEntry(normalize(file));
    const entry = asset && index.getEntry(getAlternatesKey(asset));
    return entry ? describeSound(entry) : null;
  };
  api.getIndexedSounds = async ({ filter, failedOnly, limit }) => {
    await loaded;
    const words = (filter ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const matching = index
      .getEntries()
      .filter(
        ({ path, failed }) =>
          (!failedOnly || failed) && words.every((word) => path.toLowerCase().includes(word)),
      );
    return {
      total: matching.length,
      sounds: matching.slice(-limit).reverse().map(describeSound),
    };
  };

  // Otherwise the process disappearing looks like a crash
  const beforeQuit = () => {
    stop(STOP_REASON);
  };
  app.on('before-quit', beforeQuit);

  return {
    /** Catches up with new sounds, unless the user never started it or stopped it */
    startAutomatically: async () => {
      if (current === project && store.get('soundSearch') === 'on') {
        start();
      }
    },
    cleanup: () => {
      if (current === project) {
        current = undefined;
      }
      app.off('before-quit', beforeQuit);
      stop(STOP_REASON);
    },
  };
}
