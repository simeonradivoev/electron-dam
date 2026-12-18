/* eslint-disable no-await-in-loop */
import { execFile } from 'child_process';
import { createReadStream, createWriteStream } from 'fs';
import { mkdir, open, readdir, rm, rmdir, stat, unlink } from 'fs/promises';
import { homedir } from 'os';
import path from 'path';
import { Readable } from 'stream';
import { text } from 'stream/consumers';
import { pipeline } from 'stream/promises';
import { setTimeout as wait } from 'timers/promises';
import { promisify } from 'util';
import { createGunzip } from 'zlib';
import { shell } from 'electron';
import log from 'electron-log/main';
import { renameWithRetry } from 'main/storage/json-file';
import { toFileName } from 'main/util';
import tar from 'tar-stream';

export const UNITY_URL = 'https://assetstore.unity.com';
export const UNITY_PACKAGE_EXTENSION = '.unitypackage';

// Each chunk waits for Electron's event loop, so the default of 16 KB takes ten times as long
const CHUNK_SIZE = 1024 * 1024;

// Store pages end with the package id, e.g. /packages/tools/network/some-name-199115
export const getUnityProductId = (url: string) =>
  url.match(/assetstore\.unity\.com\/packages\/[^?#]*?(\d+)\/?(?:[?#].*)?$/i)?.[1];

/** The store's "Open in Unity" links, which show a package in Unity's Package Manager */
export const UNITY_EDITOR_PROTOCOL = 'com.unity3d.kharma://';
export const getUnityEditorLink = (productId: string) => `com.unity3d.kharma:content/${productId}`;

/** @param category A path, such as 3D/Environments/Fantasy */
export const categoryToTags = (category: string | null | undefined) =>
  (category ?? '')
    .split('/')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

interface PackageHeader {
  id?: string;
  title?: string;
  version?: string;
  category?: { label?: string };
  publisher?: { label?: string };
}

const DOWNLOADS_FOLDER = 'Asset Store-5.x';

function getDefaultCacheRoot() {
  switch (process.platform) {
    case 'win32':
      return path.join(process.env.APPDATA ?? path.join(homedir(), 'AppData/Roaming'), 'Unity');
    case 'darwin':
      return path.join(homedir(), 'Library/Unity');
    default:
      return path.join(homedir(), '.local/share/unity3d');
  }
}

/** The folder chosen in Unity's preferences, kept in the registry as a string in REG_BINARY */
async function getPreferredCacheRoot() {
  if (process.platform !== 'win32') return undefined;
  const { stdout } = await promisify(execFile)(
    'reg',
    [
      'query',
      'HKCU\\Software\\Unity Technologies\\Unity Editor 5.x',
      '/f',
      'AssetStoreCacheRootPath',
    ],
    { windowsHide: true },
  ).catch(() => ({ stdout: '' }));
  const hex = stdout.match(/AssetStoreCacheRootPath\S*\s+REG_BINARY\s+([0-9A-F]+)/i)?.[1];
  return hex
    ? Buffer.from(hex, 'hex').toString('utf8').replace(/\0+$/, '').trim() || undefined
    : undefined;
}

/**
 * Where Unity keeps the packages it downloaded from the store: the folder set in its preferences,
 * and the default one, which still has those from before it was changed.
 */
export async function getUnityDownloadsDirs() {
  if (process.env.ASSETSTORE_CACHE_PATH) {
    return [path.join(process.env.ASSETSTORE_CACHE_PATH, DOWNLOADS_FOLDER)];
  }
  const roots = [await getPreferredCacheRoot(), getDefaultCacheRoot()];
  return [...new Set(roots.filter((r) => !!r).map((r) => path.join(r!, DOWNLOADS_FOLDER)))];
}

/** The store describes its packages in a JSON text, in the `A$` extra field of the gzip header */
async function readHeader(file: string): Promise<PackageHeader> {
  const handle = await open(file);
  try {
    const { buffer: start, bytesRead } = await handle.read(Buffer.alloc(12), 0, 12, 0);
    // eslint-disable-next-line no-bitwise
    const hasExtra = bytesRead === 12 && start.readUInt16BE(0) === 0x1f8b && (start[3] & 4) !== 0;
    if (!hasExtra) return {};

    const size = start.readUInt16LE(10);
    const { buffer: extra } = await handle.read(Buffer.alloc(size), 0, size, 12);
    for (let i = 0; i + 4 <= size; ) {
      const end = i + 4 + extra.readUInt16LE(i + 2);
      if (extra.toString('latin1', i, i + 2) === 'A$') {
        return JSON.parse(extra.toString('utf8', i + 4, end)) ?? {};
      }
      i = end;
    }
  } catch (error) {
    log.warn(`Could not read what ${file} says about itself`, error);
  } finally {
    await handle.close();
  }
  return {};
}

/** Packages that aren't from the store only have a file name */
export async function readUnityPackageInfo(file: string): Promise<UnityPackageInfo> {
  const { size } = await stat(file);
  const header = await readHeader(file);
  return {
    path: file,
    size,
    name: header.title || path.basename(file, path.extname(file)),
    productId: header.id ? `${header.id}` : undefined,
    publisher: header.publisher?.label,
    category: header.category?.label,
    version: header.version,
  };
}

export async function findUnityDownloads(): Promise<UnityPackageInfo[]> {
  const files: string[] = [];
  const folders = await getUnityDownloadsDirs();
  for (let i = 0; i < folders.length; i += 1) {
    const folder = folders[i];
    const entries = await readdir(folder, { recursive: true }).catch((error) => {
      // Unity makes it with the first download
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    entries
      .filter((e) => e.toLowerCase().endsWith(UNITY_PACKAGE_EXTENSION))
      .forEach((e) => files.push(path.join(folder, e)));
  }
  const packages = await Promise.all(files.map(readUnityPackageInfo));
  return packages.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Waits until Unity has downloaded a package of the store. It may write the file in place, so it
 * only counts once its size stopped changing.
 */
export async function waitForUnityDownload(
  productId: string,
  signal: AbortSignal,
  interval = 2000,
): Promise<UnityPackageInfo> {
  let last: string | undefined;
  for (;;) {
    await wait(interval, undefined, { signal });
    const found = (await findUnityDownloads().catch(() => [])).find(
      (p) => p.productId === productId,
    );
    const state = found && `${found.path}:${found.size}`;
    if (found && state === last) return found;
    last = state;
  }
}

/**
 * Moves a package Unity downloaded to the Recycle Bin, and removes the folders that are left empty.
 * Packages elsewhere aren't Unity's, and stay where they are.
 * @returns If it was Unity's
 */
export async function removeUnityDownload(file: string) {
  const isInside = (root: string) => {
    const relative = path.relative(root, file);
    return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
  };
  const root = (await getUnityDownloadsDirs()).find(isInside);
  if (!root) return false;

  await shell.trashItem(file);
  for (let dir = path.dirname(file); dir !== root; dir = path.dirname(dir)) {
    // Only empty ones can be removed
    if (
      !(await rmdir(dir).then(
        () => true,
        () => false,
      ))
    )
      break;
  }
  return true;
}

/**
 * Removes the `.meta` files Unity keeps beside each file and folder of a project, which only mean
 * something to Unity. Those that aren't Unity's, or have nothing beside them, stay.
 * @returns How many were removed
 */
export async function removeUnityMetaFiles(folder: string, signal?: AbortSignal) {
  const entries = (await readdir(folder, { recursive: true })).map((e) => path.join(folder, e));
  const names = new Set(entries.map((e) => e.toLowerCase()));
  let removed = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    signal?.throwIfAborted();
    const isMeta = entry.toLowerCase().endsWith('.meta');
    if (isMeta && names.has(entry.slice(0, -'.meta'.length).toLowerCase())) {
      const handle = await open(entry).catch(() => undefined);
      const start =
        handle && (await handle.read(Buffer.alloc(32), 0, 32, 0).finally(() => handle.close()));
      if (start?.buffer.toString('utf8', 0, start.bytesRead).startsWith('fileFormatVersion:')) {
        await unlink(entry);
        removed += 1;
      }
    }
  }
  return removed;
}

/** Path of an asset in the bundle. Names come from the package, so they must not lead out of it. */
function toLocalPath(pathname: string) {
  const parts = pathname.split(/[\\/]/).map(toFileName).filter(Boolean);
  // All assets are in this folder, it only means something to Unity
  if (parts.length > 1 && parts[0] === 'Assets') parts.shift();
  return parts.join(path.sep);
}

/**
 * Unity packages are archives with a folder for each asset, named after its id. These have the file
 * as `asset` and its place in the project as `pathname`. The rest is only useful to Unity.
 * @param workDir A folder to work in, on the same drive as the destination. It's removed at the end.
 * @param destination Must not exist. It's made once everything was read, and removed if that fails.
 */
export async function unpackUnityPackage(
  file: string,
  workDir: string,
  destination: string,
  signal: AbortSignal,
  progress: ProgressReporter,
) {
  const pathnames = new Map<string, string>();
  const assets = new Set<string>();

  const unpackEntry = async ({ name, type }: tar.Header, stream: Readable) => {
    const [id, part, ...rest] = name.replace(/^\.\//, '').split('/');
    const isPart = type === 'file' && rest.length === 0 && /^[0-9a-f]{32}$/i.test(id);
    if (isPart && part === 'asset') {
      await pipeline(stream, createWriteStream(path.join(workDir, id)), { signal });
      assets.add(id);
    } else if (isPart && part === 'pathname') {
      // Can have more lines, which aren't part of the path
      pathnames.set(id, (await text(stream)).split('\n')[0].trim());
    } else {
      stream.resume();
    }
  };

  try {
    await mkdir(workDir, { recursive: true });

    const extract = tar.extract();
    extract.on('entry', (header, stream, next) => {
      unpackEntry(header, stream as unknown as Readable)
        .then(() => next())
        .catch(next);
    });

    const { size } = await stat(file);
    const source = createReadStream(file, { highWaterMark: CHUNK_SIZE });
    source.on('data', () => progress((source.bytesRead / size) * 0.9));
    await pipeline(source, createGunzip({ chunkSize: CHUNK_SIZE }), extract, { signal });

    const unpacked = Array.from(assets, (id) => ({
      id,
      localPath: toLocalPath(pathnames.get(id) ?? ''),
    })).filter(({ localPath }) => localPath);
    if (unpacked.length === 0) throw new Error('There are no assets in the package');

    try {
      // Moved one by one, as the file watcher keeps folders open and Windows can't move those
      for (let i = 0; i < unpacked.length; i += 1) {
        signal.throwIfAborted();
        const target = path.join(destination, unpacked[i].localPath);
        await mkdir(path.dirname(target), { recursive: true });
        await renameWithRetry(path.join(workDir, unpacked[i].id), target);
      }
    } catch (error) {
      await rm(destination, { recursive: true, force: true, maxRetries: 3 });
      throw error;
    }
    progress(1);
  } finally {
    await rm(workDir, { recursive: true, force: true, maxRetries: 3 });
  }
}
