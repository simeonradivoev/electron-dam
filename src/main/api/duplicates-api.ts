import { createHash } from 'crypto';
import { existsSync } from 'fs';
import { mkdir, open, readdir, readFile, rename, stat, writeFile } from 'fs/promises';
import path, { normalize } from 'path';
import zlib from 'zlib';
import { shell } from 'electron';
import log from 'electron-log/main';
import Store from 'electron-store';
import { addTask } from 'main/managers/task-manager';
import { createLimiter, FilePath, getProjectDir, ignoredFilesMatch, walkLimit } from 'main/util';
import StreamZip from 'node-stream-zip';
import {
  BundleMetaFile,
  MainIpcGetter,
  MetaFileExtension,
  StoreSchema,
} from '../../shared/constants';
import { forAllAssetsInProject } from './file-system-api';
import { getAllEntries } from './search/Orama';
import { removeIndex } from './search/serach-api';
import { getSoundCounts, getSoundVectors } from './search/sound-api';

/** Node has it since 22.2, its types here are older */
const { crc32 } = zlib as unknown as { crc32: (data: Uint8Array, value?: number) => number };

const reportsFolder = '.dam-reports';
const hashCacheVersion = 1;
const scanCacheVersion = 1;
/** Bytes read to tell files of the same size apart before reading them whole */
const headBytes = 64 * 1024;
const chunkBytes = 1024 * 1024;
/** Packs are listed when at least this share of their files has copies in other packs */
const packShare = 0.8;
/** Sounds are listed as near-identical from this similarity on */
const similarThreshold = 0.95;
const maxSimilarPairs = 20000;
/** Made by the system, and of no use to anyone */
const systemFiles = new Set(['thumbs.db', 'desktop.ini', '.ds_store']);

/** Reading files whole is slow, and Node's file threads are shared with the rest of the app */
const hashLimit = createLimiter(2);

interface Item extends DuplicateCopy {
  mtimeMs: number;
  /** Size and CRC32 of the content, when another item has the same size */
  key?: string;
  /** The zip file it is in */
  zip?: string;
  /** For items in zip files, as the zip lists it */
  crc?: number;
}

interface PackInfo {
  id: string;
  items: Item[];
  isZip: boolean;
  isBundle: boolean;
  hasMetadata: boolean;
}

/** What a scan found, kept to check removals against */
interface ScanState {
  scan: DuplicatesScan;
  byKey: Map<string, Item[]>;
  byPath: Map<string, Item>;
  packs: Map<string, PackInfo>;
}

function cancelled() {
  const error = new Error('Cancelled');
  error.name = 'Cancelled';
  return error;
}

const isCancelled = (error: unknown) => error instanceof Error && error.name === 'Cancelled';

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) {
    throw cancelled();
  }
}

async function readChunks(
  absolutePath: string,
  limit: number,
  onChunk: (chunk: Uint8Array) => void,
  signal?: AbortSignal,
) {
  const handle = await open(absolutePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(Math.min(chunkBytes, Math.max(limit, 1)));
    let position = 0;
    while (position < limit) {
      if (signal?.aborted) {
        throw cancelled();
      }
      // eslint-disable-next-line no-await-in-loop
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, limit - position),
        position,
      );
      if (bytesRead === 0) {
        break;
      }
      onChunk(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
  } finally {
    await handle.close();
  }
}

function fileCrc(absolutePath: string, limit: number, signal?: AbortSignal) {
  return hashLimit(async () => {
    let crc = 0;
    await readChunks(
      absolutePath,
      limit,
      (chunk) => {
        crc = crc32(chunk, crc);
      },
      signal,
    );
    return crc;
  });
}

function fileSha256(absolutePath: string, signal?: AbortSignal) {
  return hashLimit(async () => {
    const hash = createHash('sha256');
    await readChunks(absolutePath, Infinity, (chunk) => hash.update(chunk), signal);
    return hash.digest('hex');
  });
}

async function zipEntries(absolutePath: string) {
  // eslint-disable-next-line new-cap
  const zip = new StreamZip.async({ file: absolutePath });
  try {
    return await zip.entries();
  } finally {
    await zip.close().catch(() => {});
  }
}

/** Where a file outside of bundles and zip files belongs: the second folder down */
function folderPack(filePath: string) {
  return path.dirname(filePath).split(path.sep).slice(0, 2).join(path.sep).replace(/^\.$/, '');
}

function metadataPathOf(filePath: string) {
  return filePath.toLowerCase().endsWith('.zip')
    ? `${filePath}.${BundleMetaFile}`
    : `${filePath}.${MetaFileExtension}`;
}

function formatSize(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function timestamp(time: number) {
  return new Date(time).toISOString().replace(/[:T]/g, '-').replace(/\..+$/, '');
}

/** Keeps files that are hashed in the cache folder, so that scanning again is quick */
class HashCache {
  private files = new Map<string, [size: number, mtimeMs: number, crc: number]>();

  private readonly filePath: string;

  constructor(projectDir: string) {
    this.filePath = path.join(projectDir, '.cache', 'duplicateHashes.json');
  }

  async load() {
    try {
      const data = JSON.parse(await readFile(this.filePath, 'utf8'));
      if (data.version === hashCacheVersion) {
        this.files = new Map(Object.entries(data.files));
      }
    } catch {
      // Made again
    }
  }

  get(item: Item) {
    const cached = this.files.get(item.path);
    return cached && cached[0] === item.size && cached[1] === item.mtimeMs ? cached[2] : undefined;
  }

  set(item: Item, crc: number) {
    this.files.set(item.path, [item.size, item.mtimeMs, crc]);
  }

  /** Only the files that still exist */
  async save(items: Item[]) {
    const paths = new Set(items.map((i) => i.path));
    const files = Object.fromEntries(Array.from(this.files).filter(([p]) => paths.has(p)));
    const temporary = `${this.filePath}.tmp`;
    try {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      await writeFile(temporary, JSON.stringify({ version: hashCacheVersion, files }));
      await rename(temporary, this.filePath);
    } catch (error) {
      log.error('Could not save the hashes of duplicates', error);
    }
  }
}

/** Every file of a folder, with project-relative paths */
async function listFolder(projectDir: string, folder: string): Promise<string[]> {
  const entries = await walkLimit(() =>
    readdir(path.join(projectDir, folder), { withFileTypes: true }),
  );
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const relative = path.join(folder, entry.name);
      return entry.isDirectory() ? listFolder(projectDir, relative) : [relative];
    }),
  );
  return nested.flat();
}

/** Files in a folder that the scan doesn't know, and that would be lost with it */
async function getUnmanagedFiles(projectDir: string, pack: PackInfo) {
  if (pack.isZip) {
    // Everything in a zip file is an item
    return [];
  }
  const known = new Set(pack.items.map((i) => i.path));
  const files = await listFolder(projectDir, pack.id);
  // Metadata, previews and readmes belong to the pack and go with it, and so do what the system
  // leaves in folders
  return files.filter((file) => {
    const name = path.basename(file);
    return (
      !known.has(file) &&
      !ignoredFilesMatch(file) &&
      name !== BundleMetaFile &&
      !systemFiles.has(name.toLowerCase())
    );
  });
}

/* ------------------------------------------------------------------------------------------------ */
/*                                              Scan                                                */
/* ------------------------------------------------------------------------------------------------ */

async function collectItems(
  store: Store<StoreSchema>,
  projectDir: string,
  signal: AbortSignal,
  progress: ProgressReporter,
) {
  const items: Item[] = [];
  const zips: FileTreeNode[] = [];
  const bundles = new Set<string>();
  progress(0, 'Listing files');
  await forAllAssetsInProject(
    store,
    async (node) => {
      if (node.isDirectory) {
        return;
      }
      if (node.isArchived) {
        zips.push(node);
      }
      if (node.bundlePath) {
        bundles.add(node.bundlePath);
      }
      if (node.stats.size > 0) {
        items.push({
          path: node.path,
          size: node.stats.size,
          mtimeMs: node.stats.mtimeMs,
          pack: node.bundlePath ?? folderPack(node.path),
          inZip: false,
          hasMetadata: !!node.hasMetadata,
        });
      }
    },
    true,
    signal,
    false,
    { archives: false },
  );
  throwIfAborted(signal);

  progress(0, `Reading ${zips.length.toLocaleString()} zip files`);
  await Promise.all(
    zips.map(async (zip) => {
      try {
        const entries = await walkLimit(() => zipEntries(path.join(projectDir, zip.path)));
        Object.values(entries).forEach((entry) => {
          if (entry.isDirectory || entry.size === 0 || ignoredFilesMatch(entry.name)) {
            return;
          }
          items.push({
            path: path.join(zip.path, entry.name),
            size: entry.size,
            mtimeMs: entry.time,
            // A zip in a bundle's folder is part of it
            pack: zip.bundlePath ?? zip.path,
            inZip: true,
            zip: zip.path,
            crc: entry.crc,
            hasMetadata: false,
          });
        });
      } catch (error) {
        log.warn(`Could not read ${zip.path} to find duplicates`, error);
      }
    }),
  );
  return { items, zips, bundles };
}

/** Gives items that have the same content the same key */
async function hashItems(
  projectDir: string,
  items: Item[],
  cache: HashCache,
  signal: AbortSignal,
  progress: ProgressReporter,
) {
  const bySize = new Map<number, Item[]>();
  items.forEach((item) => {
    const list = bySize.get(item.size);
    if (list) list.push(item);
    else bySize.set(item.size, [item]);
  });

  const warn = (item: Item, error: unknown) => {
    if (isCancelled(error)) throw error;
    log.warn(`Could not read ${item.path} to find duplicates`, error);
  };

  // Items in zip files come with their CRC32, so files of their size have to be read whole, as do
  // small files. Others only if their start is the same as that of another.
  const toRead: Item[] = [];
  const headGroups: Item[][] = [];
  bySize.forEach((list) => {
    if (list.length < 2) return;
    list
      .filter((i) => i.inZip)
      .forEach((i) => {
        i.key = `${i.size}:${i.crc}`;
      });
    const onDisk = list.filter((i) => !i.inZip);
    const cached = onDisk.filter((i) => cache.get(i) !== undefined);
    const uncached = onDisk.filter((i) => cache.get(i) === undefined);
    toRead.push(...cached);
    if (onDisk.length < list.length || onDisk[0].size <= headBytes || cached.length) {
      // Compared with what is known of the others, which needs all of it
      toRead.push(...uncached);
    } else if (uncached.length > 1) {
      headGroups.push(uncached);
    }
  });

  const headCount = headGroups.reduce((sum, list) => sum + list.length, 0);
  let headsDone = 0;
  await Promise.all(
    headGroups.map(async (list) => {
      const byHead = new Map<number, Item[]>();
      await Promise.all(
        list.map(async (item) => {
          try {
            const head = await fileCrc(path.join(projectDir, item.path), headBytes, signal);
            byHead.set(head, [...(byHead.get(head) ?? []), item]);
          } catch (error) {
            warn(item, error);
          }
          headsDone += 1;
          if (headsDone % 50 === 0) {
            progress(
              0.1 + (0.2 * headsDone) / headCount,
              `Comparing the start of ${headCount.toLocaleString()} files of the same size`,
            );
          }
        }),
      );
      byHead.forEach((same) => {
        if (same.length > 1) toRead.push(...same);
      });
    }),
  );
  throwIfAborted(signal);

  // Cached ones are quick, so the progress goes by what has to be read
  const totalBytes = toRead.reduce((sum, i) => sum + (cache.get(i) === undefined ? i.size : 0), 0);
  let bytesDone = 0;
  const detail = `Reading ${formatSize(totalBytes)} of files that start the same`;
  progress(0.3, detail);
  await Promise.all(
    toRead.map(async (item) => {
      try {
        let crc = cache.get(item);
        if (crc === undefined) {
          crc = await fileCrc(path.join(projectDir, item.path), Infinity, signal);
          cache.set(item, crc);
          bytesDone += item.size;
          progress(0.3 + (0.6 * bytesDone) / Math.max(totalBytes, 1), detail);
        }
        item.key = `${item.size}:${crc}`;
      } catch (error) {
        warn(item, error);
      }
    }),
  );
  throwIfAborted(signal);
}

function groupPacks(items: Item[], zips: FileTreeNode[]) {
  const zipPaths = new Set(zips.map((z) => z.path));
  const zipBundles = new Set(zips.filter((z) => z.hasMetadata).map((z) => z.path));
  const packs = new Map<string, PackInfo>();
  items.forEach((item) => {
    // Zip files are compared by what's in them
    if (!item.inZip && zipPaths.has(item.path)) {
      return;
    }
    let pack = packs.get(item.pack);
    if (!pack) {
      const isZip = zipPaths.has(item.pack);
      const isBundle = isZip ? zipBundles.has(item.pack) : false;
      pack = { id: item.pack, items: [], isZip, isBundle, hasMetadata: isBundle };
      packs.set(item.pack, pack);
    }
    pack.items.push(item);
  });
  return packs;
}

/** How likely a copy is the one to keep, higher first */
function keepScore(item: Item, packSizes: Map<string, number>, removedPacks: Set<string>) {
  return [
    removedPacks.has(item.pack) ? 0 : 1,
    item.hasMetadata ? 1 : 0,
    packSizes.get(item.pack) ?? 0,
    -item.path.split(path.sep).length,
    -item.path.length,
  ];
}

function compareScores(a: number[], b: number[]) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return b[i] - a[i];
  }
  return 0;
}

async function findPacks(
  projectDir: string,
  packs: Map<string, PackInfo>,
  byKey: Map<string, Item[]>,
  bundles: Set<string>,
  signal: AbortSignal,
) {
  const results: DuplicatePack[] = [];
  packs.forEach((pack) => {
    if (bundles.has(pack.id)) {
      pack.isBundle = true;
      pack.hasMetadata = true;
    }
    const shared = new Map<string, number>();
    let copiedElsewhere = 0;
    pack.items.forEach((item) => {
      const others = new Set(
        (item.key ? (byKey.get(item.key) ?? []) : [])
          .map((copy) => copy.pack)
          .filter((p) => p !== pack.id),
      );
      if (others.size > 0) copiedElsewhere += 1;
      others.forEach((p) => shared.set(p, (shared.get(p) ?? 0) + 1));
    });
    if (pack.items.length < 2 || copiedElsewhere / pack.items.length < packShare) {
      return;
    }
    const [closestId, closestShared] = Array.from(shared).sort((a, b) => b[1] - a[1])[0];
    results.push({
      id: pack.id,
      isZip: pack.isZip,
      isBundle: pack.isBundle,
      files: pack.items.length,
      size: pack.items.reduce((sum, i) => sum + i.size, 0),
      copiedElsewhere,
      closest: {
        id: closestId,
        files: packs.get(closestId)?.items.length ?? 0,
        shared: closestShared,
      },
      hasMetadata: pack.hasMetadata,
      suggested: false,
    });
  });

  // A pack is suggested when one other pack that stays has all of its files, so that the copies
  // aren't spread over several. The least valuable first: the fewest files with metadata, zip
  // files before folders, the smallest.
  const removedPaths = new Set<string>();
  const metadataCount = (id: string) =>
    packs.get(id)?.items.filter((i) => i.hasMetadata).length ?? 0;
  const order = results
    .filter((r) => r.closest?.shared === r.files && r.id !== '')
    .sort(
      (a, b) =>
        metadataCount(a.id) - metadataCount(b.id) ||
        Number(b.isZip) - Number(a.isZip) ||
        a.files - b.files ||
        b.id.length - a.id.length,
    );
  // eslint-disable-next-line no-restricted-syntax
  for (const candidate of order) {
    throwIfAborted(signal);
    const pack = packs.get(candidate.id)!;
    // The packs that still have a copy of every file
    let containers: Set<string> | undefined;
    // eslint-disable-next-line no-restricted-syntax
    for (const item of pack.items) {
      const holding = new Set(
        (byKey.get(item.key!) ?? [])
          .filter((copy) => copy.pack !== pack.id && !removedPaths.has(copy.path))
          .map((copy) => copy.pack),
      );
      containers = containers
        ? new Set(Array.from(containers).filter((c) => holding.has(c)))
        : holding;
      if (containers.size === 0) break;
    }
    const unmanaged = containers?.size
      ? // eslint-disable-next-line no-await-in-loop
        await getUnmanagedFiles(projectDir, pack).catch(() => ['(could not be listed)'])
      : [];
    if (unmanaged.length) {
      candidate.unmanaged = unmanaged.slice(0, 5);
    } else if (containers?.size) {
      candidate.suggested = true;
      pack.items.forEach((item) => removedPaths.add(item.path));
    }
  }
  return results.sort((a, b) => Number(b.suggested) - Number(a.suggested) || b.size - a.size);
}

function findFileGroups(
  byKey: Map<string, Item[]>,
  packs: Map<string, PackInfo>,
  removedPacks: Set<string>,
) {
  const packSizes = new Map(Array.from(packs.values()).map((p) => [p.id, p.items.length]));
  const groups: DuplicateFileGroup[] = [];
  byKey.forEach((copies, key) => {
    const onDisk = copies.filter((c) => !c.inZip);
    if (onDisk.length < 2) {
      return;
    }
    const sorted = [...onDisk].sort((a, b) =>
      compareScores(keepScore(a, packSizes, removedPacks), keepScore(b, packSizes, removedPacks)),
    );
    groups.push({
      id: key,
      size: copies[0].size,
      copies: copies.map(({ path: p, size, pack, inZip, hasMetadata }) => ({
        path: p,
        size,
        pack,
        inZip,
        hasMetadata,
      })),
      keep: sorted[0].path,
      remove: sorted.slice(1).map((c) => c.path),
    });
  });
  return groups.sort((a, b) => b.size * (b.copies.length - 1) - a.size * (a.copies.length - 1));
}

/** Random hyperplanes, the same every time */
function hyperplanes(count: number, dimensions: number) {
  let seed = 42;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296 - 0.5;
  };
  return Array.from({ length: count }, () => Float32Array.from({ length: dimensions }, random));
}

/**
 * Pairs of sounds the sound index finds almost the same. Comparing every pair would take minutes,
 * so only sounds that land in the same bucket of some random projection are compared.
 */
async function findSimilarSounds(
  projectDir: string,
  identical: (a: string, b: string) => boolean,
  signal: AbortSignal,
) {
  const sounds = await getSoundVectors(projectDir);
  if (sounds.length < 2) {
    return [];
  }
  const dimensions = sounds[0].vector.length;
  // Sounds 98% alike share a bucket in one of the tables almost always, 95% alike mostly
  const tables = 12;
  const bits = 16;
  const planes = hyperplanes(tables * bits, dimensions);
  const buckets = new Map<string, number[]>();
  for (let index = 0; index < sounds.length; index += 1) {
    const { vector } = sounds[index];
    if (index % 200 === 0) {
      throwIfAborted(signal);
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    }
    for (let t = 0; t < tables; t += 1) {
      let code = 0;
      for (let b = 0; b < bits; b += 1) {
        const plane = planes[t * bits + b];
        let dot = 0;
        for (let i = 0; i < dimensions; i += 1) dot += plane[i] * vector[i];
        // eslint-disable-next-line no-bitwise
        if (dot > 0) code |= 1 << b;
      }
      const key = `${t}:${code}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.push(index);
      else buckets.set(key, [index]);
    }
  }

  const seen = new Set<number>();
  const pairs: SimilarSoundPair[] = [];
  let compared = 0;
  // eslint-disable-next-line no-restricted-syntax
  for (const bucket of buckets.values()) {
    for (let x = 0; x < bucket.length; x += 1) {
      for (let y = x + 1; y < bucket.length; y += 1) {
        const i = Math.min(bucket[x], bucket[y]);
        const j = Math.max(bucket[x], bucket[y]);
        const id = i * sounds.length + j;
        if (!seen.has(id)) {
          seen.add(id);
          const a = sounds[i].vector;
          const b = sounds[j].vector;
          let similarity = 0;
          for (let d = 0; d < dimensions; d += 1) similarity += a[d] * b[d];
          if (similarity >= similarThreshold && !identical(sounds[i].path, sounds[j].path)) {
            pairs.push({
              a: sounds[i].path,
              b: sounds[j].path,
              similarity: Math.min(similarity, 1),
            });
          }
          compared += 1;
          // Lets the app handle other things
          if (compared % 20000 === 0) {
            throwIfAborted(signal);
            // eslint-disable-next-line no-await-in-loop
            await new Promise((resolve) => {
              setImmediate(resolve);
            });
          }
        }
      }
    }
  }
  return pairs.sort((a, b) => b.similarity - a.similarity).slice(0, maxSimilarPairs);
}

/* ------------------------------------------------------------------------------------------------ */
/*                                             Reports                                              */
/* ------------------------------------------------------------------------------------------------ */

const code = (text: string) => `\`${text.replace(/`/g, "'")}\``;

function scanReport(scan: DuplicatesScan) {
  const removable = scan.files.flatMap((g) => g.remove.map(() => g.size));
  const suggestedPacks = scan.packs.filter((p) => p.suggested);
  const lostMetadata = scan.files.flatMap((g) =>
    g.copies.filter((c) => g.remove.includes(c.path) && c.hasMetadata).map((c) => c.path),
  );
  const lines: string[] = [
    `# Duplicates`,
    '',
    `Scanned ${new Date(scan.created).toLocaleString()} in ${code(scan.projectDir)}: ${scan.assets.toLocaleString()} files, including those in zip files.`,
    '',
    '## Summary',
    '',
    `- **${scan.files.length.toLocaleString()}** groups of identical files. Removing the suggested copies frees **${formatSize(removable.reduce((a, b) => a + b, 0))}** in ${removable.length.toLocaleString()} files.`,
    `- **${scan.packs.length.toLocaleString()}** packs have at least ${packShare * 100}% of their files in other packs. **${suggestedPacks.length}** of them have copies of all their files, and are suggested for removal.`,
    `- **${scan.similarSounds.length.toLocaleString()}** pairs of near-identical sounds, ${scan.soundsIndexed.toLocaleString()} of ${scan.soundsTotal.toLocaleString()} sounds compared. These are for review only and none is selected.`,
    '',
    '## Steps',
    '',
    '1. Back up the library, or make sure a backup is recent. Removed files go to the Recycle Bin, which Windows empties by itself when it gets full.',
    '2. Open **Duplicates** in the app. Review the packs first: removing a pack removes its folder or zip file with its bundle metadata, preview and readme.',
    '3. Review the identical files. The kept copy of each group is suggested: the one with tags or a description, then the one in the larger pack. Change it where another place suits you better.',
    `4. Copies that are removed take their tags and descriptions with them. ${lostMetadata.length ? `${lostMetadata.length} of the suggested ones have some, listed below with *has metadata*.` : 'None of the suggested ones has any.'}`,
    '5. Near-identical sounds are only similar to the sound index, they are not the same file. Listen to both before selecting one.',
    "6. Press **Remove**. Each file is compared byte for byte with a copy that stays right before it is moved, and is skipped if they differ. A pack is skipped if it holds files the app doesn't list that have no copy.",
    '7. Check the removal log written next to this report, and the library. Restore anything from the Recycle Bin by its original path. Empty the Recycle Bin when you are sure.',
    '',
  ];

  if (scan.packs.length) {
    lines.push(
      '## Duplicate packs',
      '',
      '| Pack | Files | Size | In other packs | Closest pack | Suggested |',
    );
    lines.push('| --- | --- | --- | --- | --- | --- |');
    scan.packs.forEach((p) => {
      lines.push(
        `| ${code(p.id || '(project root)')}${p.isZip ? ' (zip)' : ''} | ${p.files} | ${formatSize(p.size)} | ${p.copiedElsewhere} | ${p.closest ? `${code(p.closest.id)}: ${p.closest.shared} of its ${p.closest.files}` : ''} | ${p.suggested ? 'remove' : ''}${p.unmanaged ? `keep, it also holds ${p.unmanaged.map(code).join(', ')}` : ''} |`,
      );
    });
    lines.push('');
  }

  if (scan.files.length) {
    lines.push('## Identical files', '');
    scan.files.forEach((group) => {
      lines.push(`- ${formatSize(group.size)}, ${group.copies.length} copies`);
      group.copies.forEach((copy) => {
        let action = 'in zip';
        if (!copy.inZip) action = copy.path === group.keep ? '**keep**' : 'remove';
        lines.push(`  - ${action} ${code(copy.path)}${copy.hasMetadata ? ' *has metadata*' : ''}`);
      });
    });
    lines.push('');
  }

  if (scan.similarSounds.length) {
    const shown = scan.similarSounds.slice(0, 1000);
    lines.push('## Near-identical sounds', '');
    if (shown.length < scan.similarSounds.length) {
      lines.push(`The ${shown.length} most similar pairs, the app lists all of them.`, '');
    }
    shown.forEach((pair) => {
      lines.push(`- ${(pair.similarity * 100).toFixed(1)}% ${code(pair.a)} and ${code(pair.b)}`);
    });
    lines.push('');
  }
  return lines.join('\n');
}

function removalReport(result: DuplicateRemovalResult, created: number) {
  const size = result.removed.reduce((sum, r) => sum + r.size, 0);
  const lines = [
    '# Removed duplicates',
    '',
    `${new Date(created).toLocaleString()}: moved ${result.removed.length.toLocaleString()} files and packs (${formatSize(size)}) to the Recycle Bin, skipped ${result.skipped.length.toLocaleString()}.`,
    '',
    'To undo, open the Recycle Bin and restore them by their original location. Their metadata files went with them.',
    '',
  ];
  if (result.removed.length) {
    lines.push('## Moved to the Recycle Bin', '');
    result.removed.forEach((r) => {
      let kept = '';
      if (r.keptCopy) {
        kept =
          r.kind === 'similar'
            ? `, similar to ${code(r.keptCopy)}`
            : `, a copy stays at ${code(r.keptCopy)}`;
      }
      lines.push(`- ${r.kind} ${code(r.path)}${kept}`);
    });
    lines.push('');
  }
  if (result.skipped.length) {
    lines.push('## Skipped', '');
    result.skipped.forEach((s) => lines.push(`- ${s.kind} ${code(s.path)}: ${s.reason}`));
    lines.push('');
  }
  return lines.join('\n');
}

/** Returns the project-relative path */
async function writeReport(projectDir: string, name: string, content: string) {
  const relative = path.join(reportsFolder, name);
  await mkdir(path.join(projectDir, reportsFolder), { recursive: true });
  await writeFile(path.join(projectDir, relative), content, 'utf8');
  return relative;
}

/* ------------------------------------------------------------------------------------------------ */
/*                                              API                                                 */
/* ------------------------------------------------------------------------------------------------ */

export default function InitializeDuplicatesApi(api: MainIpcGetter, store: Store<StoreSchema>) {
  const projectDir = getProjectDir(store) ?? '';
  const scanCachePath = path.join(projectDir, '.cache', 'duplicatesScan.json');
  let state: ScanState | undefined;
  /** A scan from an earlier session, which can be shown but not removed from */
  let savedScan: DuplicatesScan | null | undefined;

  async function scan(signal: AbortSignal, progress: ProgressReporter) {
    const cache = new HashCache(projectDir);
    await cache.load();
    const { items, zips, bundles } = await collectItems(store, projectDir, signal, progress);
    await hashItems(projectDir, items, cache, signal, progress);
    await cache.save(items);

    progress(0.9, 'Comparing packs');
    const byKey = new Map<string, Item[]>();
    items.forEach((item) => {
      if (!item.key) return;
      const list = byKey.get(item.key);
      if (list) list.push(item);
      else byKey.set(item.key, [item]);
    });
    Array.from(byKey).forEach(([key, list]) => {
      if (list.length < 2) byKey.delete(key);
    });
    // Items without copies don't need a key
    items.forEach((item) => {
      if (item.key && !byKey.has(item.key)) item.key = undefined;
    });

    const packs = groupPacks(items, zips);
    const packResults = await findPacks(projectDir, packs, byKey, bundles, signal);
    const removedPacks = new Set(packResults.filter((p) => p.suggested).map((p) => p.id));
    const files = findFileGroups(byKey, packs, removedPacks);

    progress(0.95, 'Comparing sounds');
    const byPath = new Map(items.map((item) => [item.path, item]));
    const similarSounds = await findSimilarSounds(
      projectDir,
      (a, b) => {
        const keyA = byPath.get(a)?.key;
        return !!keyA && keyA === byPath.get(b)?.key;
      },
      signal,
    );
    const soundCounts = getSoundCounts();

    const result: DuplicatesScan = {
      created: Date.now(),
      projectDir,
      assets: items.length,
      files,
      packs: packResults,
      similarSounds,
      soundsIndexed: soundCounts.indexed,
      soundsTotal: soundCounts.total,
    };
    try {
      result.reportPath = await writeReport(
        projectDir,
        `duplicates-${timestamp(result.created)}.md`,
        scanReport(result),
      );
    } catch (error) {
      log.error('Could not write the duplicates report', error);
    }
    state = { scan: result, byKey, byPath, packs };
    savedScan = result;
    await mkdir(path.dirname(scanCachePath), { recursive: true });
    await writeFile(
      scanCachePath,
      JSON.stringify({ version: scanCacheVersion, scan: result }),
    ).catch((error) => log.error('Could not save the duplicates scan', error));
    return result;
  }

  /* ------------------------------------------- Removal ------------------------------------------ */

  const zipCrcs = new Map<string, Promise<Map<string, number>>>();
  /** What a zip says the CRC32 of each entry is, read again now */
  async function zipEntryCrc(item: Item) {
    let entries = zipCrcs.get(item.zip!);
    if (!entries) {
      entries = zipEntries(path.join(projectDir, item.zip!)).then(
        (list) =>
          new Map(Object.values(list).map((e) => [path.join(item.zip!, e.name), e.crc] as const)),
      );
      zipCrcs.set(item.zip!, entries);
    }
    return (await entries).get(item.path);
  }

  async function sameContent(item: Item, copy: Item, signal: AbortSignal) {
    if (!item.inZip && !copy.inZip) {
      const [a, b] = await Promise.all([
        stat(path.join(projectDir, item.path)),
        stat(path.join(projectDir, copy.path)),
      ]);
      if (a.size !== b.size) return false;
      const [hashA, hashB] = await Promise.all([
        fileSha256(path.join(projectDir, item.path), signal),
        fileSha256(path.join(projectDir, copy.path), signal),
      ]);
      return hashA === hashB;
    }
    // Zip files only tell the CRC32 of what's in them
    const crcOf = async (i: Item) =>
      i.inZip ? zipEntryCrc(i) : fileCrc(path.join(projectDir, i.path), Infinity, signal);
    const [crcA, crcB] = await Promise.all([crcOf(item), crcOf(copy)]);
    return crcA !== undefined && crcA === crcB && item.size === copy.size;
  }

  function exists(item: Item) {
    return existsSync(path.join(projectDir, item.inZip ? item.zip! : item.path));
  }

  /** A copy that stays, compared with it now. The preferred one first. */
  async function findKeptCopy(
    item: Item,
    removed: Set<string>,
    excludePack: string | undefined,
    signal: AbortSignal,
    preferred?: string,
  ) {
    const copies = (item.key ? (state?.byKey.get(item.key) ?? []) : [])
      .filter(
        (c) =>
          c.path !== item.path &&
          !removed.has(c.path) &&
          !(c.zip && removed.has(c.zip)) &&
          c.pack !== excludePack,
      )
      .sort((a, b) => Number(b.path === preferred) - Number(a.path === preferred));
    // eslint-disable-next-line no-restricted-syntax
    for (const copy of copies) {
      throwIfAborted(signal);
      // eslint-disable-next-line no-await-in-loop
      if (exists(copy) && (await sameContent(item, copy, signal).catch(() => false))) {
        return copy;
      }
    }
    return undefined;
  }

  /** Tests move files here instead of to the Recycle Bin */
  const testTrash = process.env.DAM_TEST_TRASH_DIR;

  async function moveToTrash(relative: string) {
    const absolute = path.join(projectDir, relative);
    if (testTrash) {
      const destination = path.join(testTrash, relative);
      await mkdir(path.dirname(destination), { recursive: true });
      await rename(absolute, destination);
    } else {
      await shell.trashItem(absolute);
    }
  }

  async function trash(relative: string) {
    await moveToTrash(relative);
    const metadata = metadataPathOf(relative);
    if (existsSync(path.join(projectDir, metadata))) {
      await moveToTrash(metadata);
    }
  }

  async function removeFromIndex(relative: string, isFolder: boolean) {
    const prefix = `${relative}${path.sep}`;
    const paths = isFolder
      ? getAllEntries()
          .filter((e) => e.path === relative || e.path.startsWith(prefix))
          .map((e) => e.path)
      : [relative];
    await Promise.all(
      paths.map((p) => removeIndex(new FilePath(projectDir, p)).catch(() => undefined)),
    );
  }

  async function removePack(
    id: string,
    removed: Set<string>,
    result: DuplicateRemovalResult,
    signal: AbortSignal,
  ) {
    const pack = state!.packs.get(id);
    const skip = (reason: string) => result.skipped.push({ path: id, kind: 'pack', reason });
    if (!pack || id === '') {
      skip('Not a pack the scan found');
      return;
    }
    if (!existsSync(path.join(projectDir, id))) {
      skip('It is gone');
      return;
    }
    const unmanaged = await getUnmanagedFiles(projectDir, pack);
    if (unmanaged.length) {
      skip(
        `Holds ${unmanaged.length} files the app doesn't list, such as ${unmanaged[0]}. Remove its duplicate files instead.`,
      );
      return;
    }
    let kept: Item | undefined;
    // eslint-disable-next-line no-restricted-syntax
    for (const item of pack.items) {
      // eslint-disable-next-line no-await-in-loop
      const copy = await findKeptCopy(item, removed, id, signal);
      if (!copy) {
        skip(`${item.path} has no identical copy that stays`);
        return;
      }
      kept ??= copy;
    }
    await trash(id);
    pack.items.forEach((item) => removed.add(item.path));
    removed.add(id);
    await removeFromIndex(id, !pack.isZip);
    result.removed.push({
      path: id,
      kind: 'pack',
      keptCopy: kept?.pack,
      size: pack.items.reduce((sum, i) => sum + i.size, 0),
    });
  }

  async function removeFile(
    removal: DuplicateRemoval,
    removed: Set<string>,
    result: DuplicateRemovalResult,
    signal: AbortSignal,
  ) {
    const skip = (reason: string) =>
      result.skipped.push({ path: removal.path, kind: removal.kind, reason });
    const item = state!.byPath.get(removal.path);
    if (!item || item.inZip) {
      skip(item ? 'It is in a zip file, remove the zip as a pack' : 'Not a file the scan found');
      return;
    }
    if (removed.has(item.path) || !exists(item)) {
      skip('It is gone');
      return;
    }

    let kept: Item | undefined;
    if (removal.kind === 'similar') {
      const keep = removal.keep ? state!.byPath.get(removal.keep) : undefined;
      if (!keep || keep.path === item.path || removed.has(keep.path) || !exists(keep)) {
        skip('The sound it is similar to is gone or removed too');
        return;
      }
      kept = keep;
    } else {
      kept = await findKeptCopy(item, removed, undefined, signal, removal.keep);
      if (!kept) {
        skip('No identical copy stays');
        return;
      }
    }
    await trash(item.path);
    removed.add(item.path);
    await removeFromIndex(item.path, false);
    result.removed.push({
      path: item.path,
      kind: removal.kind,
      keptCopy: kept.path,
      size: item.size,
    });
  }

  async function removeDuplicates(
    removals: DuplicateRemoval[],
    signal: AbortSignal,
    progress: ProgressReporter,
  ) {
    if (!state) {
      throw new Error(
        'Scan for duplicates again first, the last scan is from before the app started',
      );
    }
    zipCrcs.clear();
    const result: DuplicateRemovalResult = { removed: [], skipped: [] };
    const removed = new Set<string>();
    // Packs first, so that their files are known to be gone when files are checked
    const order = [...removals].sort(
      (a, b) => Number(b.kind === 'pack') - Number(a.kind === 'pack'),
    );
    for (let i = 0; i < order.length && !signal.aborted; i += 1) {
      const removal = { ...order[i], path: normalize(order[i].path) };
      progress(i / order.length, removal.path);
      try {
        if (removal.kind === 'pack') {
          // eslint-disable-next-line no-await-in-loop
          await removePack(removal.path, removed, result, signal);
        } else {
          // eslint-disable-next-line no-await-in-loop
          await removeFile(removal, removed, result, signal);
        }
      } catch (error) {
        if (isCancelled(error)) break;
        log.error(`Could not remove duplicate ${removal.path}`, error);
        result.skipped.push({
          path: removal.path,
          kind: removal.kind,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const created = Date.now();
    try {
      result.reportPath = await writeReport(
        projectDir,
        `removed-${timestamp(created)}.md`,
        removalReport(result, created),
      );
    } catch (error) {
      log.error('Could not write the removal report', error);
    }

    // What's gone isn't a duplicate anymore
    const gone = (p: string) =>
      removed.has(p) || Array.from(removed).some((r) => p.startsWith(`${r}${path.sep}`));
    const { scan: last } = state;
    last.files = last.files
      .map((g) => ({
        ...g,
        copies: g.copies.filter((c) => !gone(c.path)),
        remove: g.remove.filter((p) => !gone(p)),
      }))
      .filter((g) => g.copies.filter((c) => !c.inZip).length > 1);
    last.packs = last.packs.filter((p) => !removed.has(p.id));
    last.similarSounds = last.similarSounds.filter((p) => !gone(p.a) && !gone(p.b));
    await writeFile(scanCachePath, JSON.stringify({ version: scanCacheVersion, scan: last })).catch(
      () => undefined,
    );
    return result;
  }

  api.getDuplicatesScan = async () => {
    if (state) return state.scan;
    if (savedScan === undefined) {
      try {
        const data = JSON.parse(await readFile(scanCachePath, 'utf8'));
        savedScan = data.version === scanCacheVersion ? data.scan : null;
      } catch {
        savedScan = null;
      }
    }
    return savedScan ?? null;
  };
  api.scanDuplicates = () =>
    addTask('Finding Duplicates', (signal, progress) => scan(signal, progress), {
      icon: 'duplicate',
    });
  api.removeDuplicates = (removals) =>
    addTask(
      'Removing Duplicates',
      (signal, progress) => removeDuplicates(removals, signal, progress),
      { icon: 'trash' },
    );
  api.openDuplicatesReport = async (reportPath) => {
    const relative = normalize(reportPath);
    // Only the reports this writes
    if (path.dirname(relative) !== reportsFolder || !relative.endsWith('.md')) {
      throw new Error('Not a duplicates report');
    }
    const error = await shell.openPath(path.join(projectDir, relative));
    if (error) throw new Error(error);
  };
}
