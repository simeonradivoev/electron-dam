/* eslint-disable no-await-in-loop */
import { spawn } from 'child_process';
import { createWriteStream } from 'fs';
import { readFile, mkdir, rename, stat, rm, copyFile } from 'fs/promises';
import path, { normalize } from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { ReadableStream } from 'stream/web';
import { app, dialog, BrowserWindow, shell, Notification, session } from 'electron';
import log from 'electron-log';
import Store from 'electron-store';
import JSZip from 'jszip';
import Loki from 'lokijs';
import StreamZip from 'node-stream-zip';
import sharp from 'sharp';
import { v4 } from 'uuid';
import z from 'zod/v3';
import {
  BundleMetaFile,
  StoreSchema,
  MainIpcGetter,
  previewTypes,
  LoginProvider,
  zipDelimiter,
  AnyMetadataChanges,
  archiveExtensions,
} from '../../shared/constants';
import { addTask } from '../managers/task-manager';
import { renameWithRetry } from '../storage/json-file';
import {
  ensureForwardPath,
  FilePath,
  getProjectDir,
  getRandom,
  getZipParentFs,
  ignoredFilesMatch,
  mkdirs,
  toFileName,
} from '../util';
import extractArchive from './bundles/archive';
import {
  categoryToTags,
  findUnityDownloads,
  getUnityDownloadsDirs,
  getUnityEditorLink,
  getUnityProductId,
  readUnityPackageInfo,
  removeUnityDownload,
  removeUnityMetaFiles,
  UNITY_EDITOR_PROTOCOL,
  UNITY_URL,
  unpackUnityPackage,
  waitForUnityDownload,
} from './bundles/unity-package';
import {
  fileEvents,
  findBundlePath,
  forAllAssetsInProject,
  getAllAssetsIn,
  getMetadata,
  getMetaId,
  isArchive,
  operateOnMetadata,
  pathExistsSync,
  pathReaddir,
  pathStat,
  resolveAssetPath,
  writeMetadata,
} from './file-system-api';
import { getSetting } from './settings';

interface MetadataIssues {
  missingDescription: boolean;
  missingTags: boolean;
  canGenerateEmbeddings: boolean;
  missingEmbeddings: boolean;
  hasBundle: boolean;
}

async function downloadFile(
  { url, headers }: BundleDownload,
  destination: string,
  signal: AbortSignal,
  progress: ProgressReporter,
) {
  const response = await fetch(url, { signal, headers });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed with status ${response.status}`);
  }

  const size = Number(response.headers.get('content-length'));
  let received = 0;
  const counter = new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      if (size) progress(Math.min(1, received / size));
      callback(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body as ReadableStream),
    counter,
    createWriteStream(destination),
    { signal },
  );
}

/** Saves the store's image into the folder. The bundle is still fine without one, so it can fail. */
async function savePreview(previewUrl: string, folder: FilePath, signal: AbortSignal) {
  if (previewTypes.some((type) => pathExistsSync(folder.join(`Preview${type}`)))) return;
  try {
    const response = await fetch(previewUrl, {
      signal: AbortSignal.any([AbortSignal.timeout(10000), signal]),
    });
    if (!response.ok) throw new Error(`Status ${response.status}`);
    const data = await response.arrayBuffer();
    await sharp(data).webp().toFile(folder.join('Preview.webp').absolute);
  } catch (error) {
    signal.throwIfAborted();
    log.warn(`Could not save the preview ${previewUrl}`, error);
  }
}

export async function checkMetadataIssues(projectDir: string, node: FileTreeNode) {
  // Most assets have none, and the walk that found it may already know
  const metadata =
    node.hasMetadata === false ? null : await getMetadata(new FilePath(projectDir, node.path));
  return {
    missingDescription: !metadata?.description,
    missingTags: !metadata?.tags?.length,
    canGenerateEmbeddings: !!metadata?.description,
    missingEmbeddings: !metadata?.embeddings,
    hasBundle: !!node.bundlePath,
  } satisfies MetadataIssues as MetadataIssues;
}

async function searchParents<T>(
  searchPath: FilePath,
  filter: (parentPath: FilePath) => Promise<T | undefined>,
): Promise<T | undefined> {
  const parentChain = searchPath.path.split(path.sep);
  const promises = parentChain.map((parentPath, index) =>
    filter(new FilePath(searchPath.projectDir, path.join(...parentChain.slice(0, index + 1)))),
  );
  const results = await Promise.all(promises);
  return results.find((result) => result !== undefined) ?? undefined;
}

export async function loadDirectoryBundle(
  bundleDirectory: FilePath,
): Promise<BundleInfo | undefined> {
  const bundlePath = bundleDirectory.join(BundleMetaFile);
  const bundleStat = await pathStat(bundlePath).catch(() => null);
  const bundle = bundleStat && (await getMetadata(bundlePath));
  if (!bundle) {
    return undefined;
  }
  return {
    id: bundleDirectory.path,
    bundle,
    isVirtual: false,
    name: path.basename(bundleDirectory.path),
    date: bundleStat.birthtime,
  };
}

export async function loadZipBundle(bundlePath: FilePath): Promise<BundleInfo | undefined> {
  const metaPath = bundlePath.with(`${bundlePath.path}.${BundleMetaFile}`);
  const metaStat = await pathStat(metaPath).catch(() => null);
  const bundle = metaStat && (await getMetadata(metaPath));
  if (!bundle) {
    return undefined;
  }
  return {
    id: bundlePath.path,
    bundle,
    isVirtual: false,
    name: path.basename(bundlePath.path),
    date: metaStat.birthtime,
  };
}

export async function searchParentBundle(
  searchPath: FilePath,
): Promise<{ bundle: BundleInfo; name: string; directory: string } | undefined> {
  return searchParents(searchPath, async (parentPath: FilePath) => {
    const bundle = await loadDirectoryBundle(parentPath);
    if (bundle) {
      return { bundle, name: path.basename(parentPath.path), directory: parentPath.path };
    }
    return undefined;
  });
}

async function createBundle(bundlePath: FilePath): Promise<boolean> {
  const bundleStat = await pathStat(bundlePath);
  if (!bundleStat.isDirectory() && !(await isArchive(bundlePath, false))) {
    return false;
  }

  const metaPath = await getMetaId(bundlePath, bundleStat);
  // It may come with one already, like when it was extracted from a download
  if (!pathExistsSync(metaPath)) {
    await writeMetadata(metaPath, {});
  }
  return true;
}

export async function findZipPreviewReadable(zipPath: FilePath) {
  const zip = new StreamZip.async({ file: path.join(zipPath.projectDir, zipPath.path) });
  for (const previewExt of previewTypes) {
    const previewEntry = await zip.entry(`Preview${previewExt}`);
    if (previewEntry) {
      return zip.stream(previewEntry);
    }
  }

  return undefined;
}

export function findFolderPreview(folder: FilePath) {
  for (let index = 0; index < previewTypes.length; index += 1) {
    const type = previewTypes[index];
    const previewPath = folder.join(`Preview${type}`);
    if (pathExistsSync(previewPath)) {
      return previewPath.path;
    }
  }

  return undefined;
}

export async function tryGetBundleEntryFromFolderPath(
  directoryPath: FilePath,
): Promise<BundleInfo | null> {
  const bundleStat = await pathStat(directoryPath).catch(() => null);
  if (bundleStat) {
    const bundle = await getMetadata(directoryPath, bundleStat);
    if (!bundle) {
      return null;
    }
    const bundleEntry: BundleInfo = {
      id: directoryPath.path,
      bundle,
      name: path.basename(directoryPath.path),
      isVirtual: false,
      date: bundleStat.birthtime,
    };

    if (bundleStat.isDirectory()) {
      const bundlePreview = findFolderPreview(directoryPath);
      bundleEntry.previewUrl = bundlePreview;
    }

    return bundleEntry;
  }

  return null;
}

async function findChildrenBundles(parent: FilePath, bundles: BundleInfo[]): Promise<void> {
  const dirs = await pathReaddir(parent, { withFileTypes: true });

  await Promise.all(
    dirs
      .filter((d) => !ignoredFilesMatch(parent.join(d.name).absolute))
      .map(async (dir) => {
        const childPath = parent.join(dir.name);
        const isZip = await isArchive(childPath, dir.isDirectory());

        if (dir.isDirectory() || isZip) {
          const bundle = await tryGetBundleEntryFromFolderPath(childPath);

          if (bundle) {
            bundles.push(bundle);
          } else if (!isZip) {
            await findChildrenBundles(childPath, bundles);
          }
        }
      }),
  );
}

export async function getVirtualBundles(
  virtualBundles: Collection<VirtualBundle>,
): Promise<BundleInfo[]> {
  return virtualBundles.find().map(
    (b) =>
      ({
        id: b.id,
        name: b.name,
        previewUrl: b.previewUrl,
        bundle: b,
        isVirtual: true,
        date: new Date(b.date),
      }) satisfies BundleInfo as BundleInfo,
  );
}

export async function getBundles(
  store: Store<StoreSchema>,
  virtualBundles?: Collection<VirtualBundle>,
): Promise<BundleInfo[]> {
  const bundles: BundleInfo[] = [];
  const projectDir = getProjectDir(store);
  if (projectDir) {
    await findChildrenBundles(new FilePath(projectDir, ''), bundles);
  }

  if (virtualBundles) {
    bundles.push(...(await getVirtualBundles(virtualBundles)));
  }

  return bundles.sort((a, b) => b.date?.getTime() - a.date?.getTime());
}

export async function findBundleInfoForFile(filePath: FilePath): Promise<BundleInfo | null> {
  const bundlePath = await findBundlePath(filePath);
  if (bundlePath) {
    return tryGetBundleEntryFromFolderPath(bundlePath);
  }
  return null;
}

export async function convertBundleToLocal(
  store: Store<StoreSchema>,
  db: Loki,
  id: string,
): Promise<boolean> {
  const virtualBundles = db.getCollection<VirtualBundle>('bundles');
  const virtualBundle = virtualBundles.findOne({ id });
  if (!virtualBundle) {
    return false;
  }

  const { canceled, filePaths } = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Zip Files', extensions: ['zip'] }],
  });

  if (canceled || filePaths.length === 0) {
    return false;
  }

  const zipPath = filePaths[0];
  const projectDir = getProjectDir(store);

  if (!projectDir) {
    return false;
  }

  const sanitizedBundleName = toFileName(virtualBundle.name);
  const destinationPath = path.join(projectDir, sanitizedBundleName);

  return addTask(`Convert ${virtualBundle.name}`, async (signal) => {
    try {
      await mkdir(destinationPath, { recursive: true });

      // Use PowerShell to expand archive
      const command = `Expand-Archive -Path "${zipPath}" -DestinationPath "${destinationPath}" -Force`;
      const child = spawn('powershell.exe', [command]);

      const cleanup = () => {
        try {
          child.kill();
        } catch (e) {
          log.error('Failed to kill process', e);
        }
      };

      signal.addEventListener('abort', cleanup);

      await new Promise<void>((resolve, reject) => {
        child.on('exit', (code) => {
          signal.removeEventListener('abort', cleanup);
          if (code === 0) {
            resolve();
          }
          // If aborted, we might get a non-zero code or just killed.
          else if (signal.aborted) {
            reject(new Error('Aborted'));
          } else {
            reject(new Error(`PowerShell exited with code ${code}`));
          }
        });
        child.on('error', (err) => {
          signal.removeEventListener('abort', cleanup);
          reject(err);
        });
      });

      if (signal.aborted) {
        throw new Error('Aborted');
      }

      // Create bundle.json
      const bundle: Bundle = {
        ...virtualBundle,
      };
      await writeMetadata(
        new FilePath(projectDir, path.join(sanitizedBundleName, BundleMetaFile)),
        bundle,
      );

      // Remove virtual bundle
      virtualBundles.findAndRemove({ id });

      return true;
    } catch (error) {
      log.error('Failed to convert bundle:', error);
      // Cleanup if possible (e.g. delete destinationPath)
      // We might want to delete the folder if it was partially created
      throw error;
    }
  });
}

async function exportBundle(
  p: FilePath,
  abort: AbortSignal,
  progress: (p: number) => void,
): Promise<void> {
  const zipFile = await dialog.showSaveDialog({
    filters: [{ name: 'Zip', extensions: ['zip'] }],
  });

  if (!zipFile.canceled && zipFile.filePath) {
    const zipFilePath = zipFile.filePath;

    if (await isArchive(p)) {
      // Already a zip, no need to repack it
      await copyFile(p.absolute, zipFilePath);
    } else {
      const bundleFiles = await getAllAssetsIn(p, abort);
      const zip = new JSZip();
      const added = new Set<string>();
      for (let i = 0; i < bundleFiles.length; i += 1) {
        abort.throwIfAborted();
        const asset = p.with(bundleFiles[i].path);
        // Files inside nested archives don't exist on disk, so export the archive itself
        const source = bundleFiles[i].isArchived ? await getZipParentFs(asset) : asset;
        if (source && !added.has(source.path)) {
          added.add(source.path);
          const entryPath = ensureForwardPath(path.relative(p.path, source.path));
          zip.file(entryPath, await readFile(source.absolute));
        }
        progress(i / bundleFiles.length);
      }

      await pipeline(
        zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true }),
        createWriteStream(zipFilePath),
        { signal: abort },
      );
    }

    new Notification({
      title: 'Bundle Exported',
      body: `Bundle exported to ${zipFilePath}`,
    }).show();
    shell.showItemInFolder(zipFilePath);
  }
}

async function getHumbleCookieHeader(): Promise<string> {
  const cookies = await session.defaultSession.cookies.get({
    domain: '.humblebundle.com',
  });

  return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
}

/* ----------------------------- Initialize API  ----------------------------- */

export default function InitializeBundlesApi(
  importers: Record<LoginProvider, BundleImporter>,
  api: MainIpcGetter,
  store: Store<StoreSchema>,
  db: Loki,
) {
  let virtualBundles = db.getCollection<VirtualBundle>('bundles');
  if (virtualBundles === null) {
    virtualBundles = db.addCollection<VirtualBundle>('bundles', {
      indices: 'id',
      unique: ['id'],
    });
  }

  /** Walks the whole project, so it is kept until a file changes */
  async function getAssetStats(projectDir: string) {
    const issues: MetadataIssues[] = [];
    let assetsSize = 0;
    await forAllAssetsInProject(
      store,
      async (node) => {
        issues.push(await checkMetadataIssues(projectDir, node));
        if (!node.isDirectory) {
          assetsSize += node.stats.size;
        }
      },
      true,
    );
    return { issues, assetsSize };
  }

  let assetStats: ReturnType<typeof getAssetStats> | undefined;
  const clearAssetStats = () => {
    assetStats = undefined;
  };
  fileEvents.on('file-added', clearAssetStats);
  fileEvents.on('file-changed', clearAssetStats);
  fileEvents.on('file-removed', clearAssetStats);
  db.on('close', () => {
    fileEvents.off('file-added', clearAssetStats);
    fileEvents.off('file-changed', clearAssetStats);
    fileEvents.off('file-removed', clearAssetStats);
  });

  async function getHomeBundles(): Promise<HomePageBundles | undefined> {
    const projectDir = getProjectDir(store);
    if (!projectDir) return undefined;
    assetStats ??= getAssetStats(projectDir).catch((error) => {
      assetStats = undefined;
      throw error;
    });
    const { issues, assetsSize } = await assetStats;

    const missingBundlesCount = issues.filter((stats) => !stats.hasBundle).length;
    const missingMetadataCount = issues.filter(
      (stats) => stats.missingDescription && stats.hasBundle,
    ).length;
    const missingEmbeddingsCount = issues.filter(
      (stats) => stats.missingEmbeddings && stats.canGenerateEmbeddings,
    ).length;
    const assetCount = issues.length;

    const bundles = await getBundles(store, virtualBundles);

    const randomIndices: Array<number> = [];
    for (let i = 0; i < Math.min(3, bundles.length); i += 1) {
      let randomIndex = Math.floor(Math.random() * bundles.length);
      while (randomIndices.includes(randomIndex)) {
        randomIndex = Math.floor(Math.random() * bundles.length);
      }
      randomIndices.push(randomIndex);
    }
    const seed = new Date(Date.now()).setHours(0, 0, 0, 0);

    return {
      random: getRandom(bundles, 3, seed.toString()),
      recent: bundles
        .sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0))
        .slice(0, Math.min(4, bundles.length)),
      stats: {
        bundleCount: bundles.length,
        virtualBundleCount: bundles.filter((b) => b.isVirtual).length,
        assetCount,
        assetsSize,
        missingMetadataCount,
        missingEmbeddingsCount,
        missingBundlesCount,
      },
    };
  }

  async function getBundle(id: string): Promise<BundleInfo | null> {
    const virtualBundle = virtualBundles.findOne({ id });
    if (virtualBundle) {
      return {
        id,
        isVirtual: true,
        bundle: virtualBundle as Bundle,
        previewUrl: virtualBundle.previewUrl,
        name: virtualBundle.name,
      } as BundleInfo;
    }
    return tryGetBundleEntryFromFolderPath(FilePath.fromStore(store, id));
  }

  async function deleteBundle(bundleId: string): Promise<void> {
    const virtualBundle = virtualBundles.findOne({ id: bundleId });
    if (virtualBundle) {
      virtualBundles.findAndRemove({ id: bundleId });
      return;
    }
    const bundlePath = FilePath.fromStore(store, normalize(bundleId));
    // Zip bundles keep their metadata next to the archive
    const metaPath = (await isArchive(bundlePath))
      ? bundlePath.with(`${bundlePath.path}.${BundleMetaFile}`)
      : bundlePath.join(BundleMetaFile);
    if (pathExistsSync(metaPath)) {
      await rm(metaPath.absolute);
    }
  }

  async function createVirtualBundle(bundle: VirtualBundle) {
    return virtualBundles.insertOne(bundle);
  }

  async function updateBundle(
    bundleId: string,
    changes: z.infer<typeof AnyMetadataChanges>,
  ): Promise<Bundle | null> {
    const validChanges = await AnyMetadataChanges.parseAsync(changes);

    const virtualBundle = virtualBundles.findOne({ id: bundleId });
    if (virtualBundle) {
      Object.assign(virtualBundle, validChanges);
      virtualBundles.update(virtualBundle);
      return virtualBundle;
    }
    return operateOnMetadata(FilePath.fromStore(store, bundleId), async (meta) => {
      Object.assign(meta, validChanges);
      return true;
    });
  }

  /** Moves what is known about a virtual bundle to its local folder, and removes the virtual one */
  async function moveToFolder(
    virtualBundle: VirtualBundle & LokiObj,
    folder: FilePath,
    signal: AbortSignal,
  ) {
    if (virtualBundle.previewUrl) await savePreview(virtualBundle.previewUrl, folder, signal);
    signal.throwIfAborted();

    await createBundle(folder);
    await operateOnMetadata(folder, async (meta) => {
      const fields: Partial<typeof virtualBundle> = { ...virtualBundle };
      delete fields.id;
      delete fields.$loki;
      delete fields.meta;
      const { tags = [], sourceUrl, sourceId, sourceType } = meta;
      // The folder can be a bundle already, so only fill in what it doesn't have
      const own = Object.entries(meta).filter(([, value]) => value !== undefined && value !== '');
      Object.assign(meta, fields, Object.fromEntries(own));
      meta.tags = Array.from(new Set([...tags, ...(virtualBundle.tags ?? [])]));
      // These belong together, and are what the user is linking the folder to
      const source = virtualBundle.sourceUrl ? virtualBundle : { sourceUrl, sourceId, sourceType };
      meta.sourceUrl = source.sourceUrl;
      meta.sourceId = source.sourceId;
      meta.sourceType = source.sourceType;
      return true;
    });
    virtualBundles.findAndRemove({ id: virtualBundle.id });
  }

  /** Turns a folder that is already in the project into the local version of a virtual bundle */
  async function linkBundleToFolder(id: string): Promise<string | undefined> {
    const virtualBundle = virtualBundles.findOne({ id });
    if (!virtualBundle) throw new Error(`Could not find virtual bundle with ID ${id}`);
    const projectDir = getProjectDir(store);
    if (!projectDir) throw new Error('Project Directory Not Set');

    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: `Choose the folder of ${virtualBundle.name}`,
      properties: ['openDirectory'],
      defaultPath: projectDir,
    });
    if (canceled || filePaths.length === 0) return undefined;

    const folder = new FilePath(projectDir, path.relative(projectDir, filePaths[0]));
    if (!folder.path || path.isAbsolute(folder.path) || folder.path.split(path.sep)[0] === '..') {
      throw new Error('Choose a folder inside the project');
    }
    const parent = await searchParentBundle(folder);
    if (parent && parent.directory !== folder.path) {
      throw new Error(`The folder is already part of the bundle ${parent.name}`);
    }

    return addTask(`Link ${virtualBundle.name}`, async (abort) => {
      await moveToFolder(virtualBundle, folder, abort);
      return folder.path;
    });
  }

  async function getUnityPackages(): Promise<UnityPackageInfo[]> {
    const getProductId = (b: BundleInfo) => getUnityProductId(b.bundle.sourceUrl ?? '');
    const inLibrary = new Set((await getBundles(store)).map(getProductId));
    return (await findUnityDownloads()).map((p) => ({
      ...p,
      inLibrary: !!p.productId && inLibrary.has(p.productId),
    }));
  }

  async function chooseUnityPackages(title = 'Choose Unity packages', multiple = true) {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title,
      defaultPath: (await getUnityDownloadsDirs())[0],
      properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [{ name: 'Unity Packages', extensions: ['unitypackage'] }],
    });
    return canceled ? [] : Promise.all(filePaths.map(readUnityPackageInfo));
  }

  /** Asks where packages go, which has to be a folder of the project outside of other bundles */
  async function chooseUnpackDestination(projectDir: string) {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Choose where to unpack to',
      properties: ['createDirectory', 'openDirectory'],
      defaultPath: projectDir,
    });
    if (canceled || filePaths.length === 0) return undefined;

    const destination = new FilePath(projectDir, path.relative(projectDir, filePaths[0]));
    if (path.isAbsolute(destination.path) || destination.path.split(path.sep)[0] === '..') {
      throw new Error('Choose a folder inside the project');
    }
    const parent = await searchParentBundle(destination);
    if (parent) throw new Error(`The folder is already part of the bundle ${parent.name}`);
    return destination;
  }

  /** @param target The virtual bundle the package is for, by default the one of the same product */
  async function unpackPackage(
    info: UnityPackageInfo,
    destination: FilePath,
    target: (VirtualBundle & LokiObj) | undefined,
    abort: AbortSignal,
    progress: ProgressReporter,
  ) {
    const { projectDir } = destination;
    const virtualBundle =
      target ??
      virtualBundles
        .find()
        .find((b) => info.productId && getUnityProductId(b.sourceUrl ?? '') === info.productId);

    const folder = destination.join(toFileName(virtualBundle?.name ?? info.name));
    if (pathExistsSync(folder)) throw new Error(`${folder.path} already exists`);
    const workDir = path.join(projectDir, '.cache', `unpack-${v4()}`);
    await unpackUnityPackage(info.path, workDir, folder.absolute, abort, progress);

    if (virtualBundle) {
      await moveToFolder(virtualBundle, folder, abort);
    } else {
      await createBundle(folder);
    }
    await operateOnMetadata(folder, async (meta) => {
      if (info.productId) {
        meta.sourceUrl ||= `${UNITY_URL}/packages/slug/${info.productId}`;
        meta.sourceType ||= LoginProvider.Unity;
      }
      if (info.publisher) meta.description ||= `By ${info.publisher}`;
      if (!meta.tags?.length) meta.tags = categoryToTags(info.category);
      return true;
    });

    // Unity's Package Manager then shows it as not downloaded, and it no longer takes up space
    if (getSetting(store, 'unityRemoveDownloads')) {
      await removeUnityDownload(info.path).catch((error) =>
        log.warn(`Could not move ${info.path} to the Recycle Bin`, error),
      );
    }
    return folder.path;
  }

  async function unpackPackages(packages: UnityPackageInfo[], target?: VirtualBundle & LokiObj) {
    const projectDir = getProjectDir(store);
    if (!projectDir) throw new Error('Project Directory Not Set');
    if (packages.length === 0) return [];

    const destination = await chooseUnpackDestination(projectDir);
    if (!destination) return [];

    return addTask(
      'Unpacking Unity Packages',
      async (abort, progress) => {
        const unpacked: string[] = [];
        const errors: string[] = [];
        for (let i = 0; i < packages.length; i += 1) {
          const { name } = packages[i];
          try {
            const id = await unpackPackage(packages[i], destination, target, abort, (p) =>
              progress((i + p) / packages.length, name),
            );
            unpacked.push(id);
          } catch (error) {
            abort.throwIfAborted();
            log.error(`Could not unpack ${packages[i].path}`, error);
            errors.push(`${name}: ${error instanceof Error ? error.message : error}`);
          }
        }
        // The others were unpacked all the same
        if (errors.length > 0) throw new Error(`Could not unpack ${errors.join(', ')}`);
        return unpacked;
      },
      { icon: 'archive' },
    );
  }

  async function unpackUnityBundle(id: string) {
    const virtualBundle = virtualBundles.findOne({ id });
    if (!virtualBundle) throw new Error(`Could not find virtual bundle with ID ${id}`);

    const productId = getUnityProductId(virtualBundle.sourceUrl ?? '');
    const downloaded = (await findUnityDownloads()).find(
      (p) => productId && p.productId === productId,
    );
    const title = `Unity hasn't downloaded ${virtualBundle.name}, choose its package`;
    const packages = downloaded ? [downloaded] : await chooseUnityPackages(title, false);
    return unpackPackages(packages, virtualBundle);
  }

  /**
   * The Asset Store's terms forbid downloading from it with anything but Unity. So this shows the
   * package in Unity's Package Manager, where the user downloads it, and unpacks it once it's there.
   * @returns The new bundle
   */
  async function downloadWithUnity(id: string) {
    const projectDir = getProjectDir(store);
    if (!projectDir) throw new Error('Project Directory Not Set');
    const virtualBundle = virtualBundles.findOne({ id });
    if (!virtualBundle) throw new Error(`Could not find virtual bundle with ID ${id}`);
    const productId = getUnityProductId(virtualBundle.sourceUrl ?? '');
    if (!productId) throw new Error(`${virtualBundle.name} has no Asset Store page`);

    // Asked first, so that nothing is left to do once Unity is done
    const destination = await chooseUnpackDestination(projectDir);
    if (!destination) return undefined;
    const folder = destination.join(toFileName(virtualBundle.name));
    if (pathExistsSync(folder)) throw new Error(`${folder.path} already exists`);

    const downloaded = (await findUnityDownloads()).find((p) => p.productId === productId);
    if (!downloaded) {
      if (!app.getApplicationNameForProtocol(UNITY_EDITOR_PROTOCOL)) {
        throw new Error(
          "Unity isn't set up to open Asset Store links. Install the Unity Editor, or download the package in Unity and use Unpack Unity Package.",
        );
      }
      await shell.openExternal(getUnityEditorLink(productId));
    }

    return addTask(
      `Downloading ${virtualBundle.name} with Unity`,
      async (abort, progress) => {
        let info = downloaded;
        if (!info) {
          progress(0, 'Waiting for Unity to download it');
          // Nobody may be there to click it, which shouldn't keep the task forever
          const timeout = AbortSignal.any([abort, AbortSignal.timeout(60 * 60 * 1000)]);
          info = await waitForUnityDownload(productId, timeout).catch((error) => {
            abort.throwIfAborted();
            throw timeout.aborted ? new Error('Unity did not download it within an hour') : error;
          });
        }
        return unpackPackage(info, destination, virtualBundle, abort, (p) =>
          progress(p, 'Unpacking'),
        );
      },
      { icon: 'download', subject: id },
    );
  }

  async function moveBundle(oldPath: string, newPath: string): Promise<boolean> {
    // 1. Verify newPath doesn't exist
    if (await stat(newPath).catch(() => false)) {
      throw new Error(`Destination already exists: ${newPath}`);
    }

    // 2. Move directory
    await rename(oldPath, newPath);

    // 4. Update virtual bundles if applicable (though move is usually for local)
    const virtualBundle = virtualBundles.findOne({ id: oldPath });
    if (virtualBundle) {
      virtualBundle.id = newPath;
      virtualBundle.name = path.basename(newPath);
      virtualBundles.update(virtualBundle);
    }

    return true;
  }

  async function downloadBundle(id: string, extract: boolean) {
    const virtualBundles = db.getCollection<VirtualBundle>('bundles');
    const virtualBundle = virtualBundles.findOne({ id });
    if (!virtualBundle) {
      throw new Error(`Could not find virtual bundle with ID ${id}`);
    }

    if (!virtualBundle.sourceType) {
      throw new Error('Could not find the source type of the bundle');
    }

    const { getDownload } = importers[virtualBundle.sourceType];
    if (!getDownload) {
      throw new Error(`Bundles from ${virtualBundle.sourceType} can't be downloaded`);
    }

    const projectDir = getProjectDir(store);
    if (!projectDir) {
      throw new Error('Project Directory Not Set');
    }
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['createDirectory', 'openDirectory'],
      defaultPath: projectDir,
    });

    if (canceled || filePaths.length <= 0) {
      throw new Error('Canceled Download');
    }

    return addTask(
      `Downloading ${virtualBundle.name}`,
      async (abort, progress) => {
        const download = await getDownload(virtualBundle, abort);
        const extension = path.extname(download.fileName).toLowerCase();
        if (!archiveExtensions.includes(extension)) {
          throw new Error(
            `Download ${download.fileName} format not supported. Only ${archiveExtensions.join(', ')} files are supported`,
          );
        }
        // Other archives can't be opened as bundles
        const isExtracted = extract || extension !== zipDelimiter;

        // Downloads can run at the same time, so they can't share a file
        const downloadPath = new FilePath(projectDir, `.cache/download-${v4()}${extension}`);
        mkdirs(new FilePath(projectDir, '.cache'));
        try {
          await downloadFile(download, downloadPath.absolute, abort, (p) =>
            progress(p * 0.6, 'Downloading'),
          );

          const filePath = filePaths[0];
          if (!filePath.startsWith(normalize(projectDir))) {
            throw new Error('Path is not in project');
          }

          const localPath = filePath.substring(projectDir.length + 1);
          const destinationPath = new FilePath(projectDir, localPath);
          const existantBundle = await findBundlePath(destinationPath);
          const existantParentBundle = await searchParentBundle(destinationPath);

          if (existantBundle || existantParentBundle) {
            throw new Error('Bundle Already exists');
          }

          await mkdir(filePath, { recursive: true });
          const fileName = toFileName(virtualBundle.name);
          let bundlePath = destinationPath;

          if (isExtracted) {
            bundlePath = destinationPath.join(fileName);
            if (pathExistsSync(bundlePath)) throw new Error(`${bundlePath.path} already exists`);
            // Only appears once it's complete, as files that keep coming slow the file watcher down
            const extractPath = path.join(projectDir, '.cache', `extract-${v4()}`);
            try {
              await mkdir(extractPath, { recursive: true });
              await extractArchive(downloadPath.absolute, extractPath, abort, (p) =>
                progress(0.6 + p * 0.35, 'Extracting'),
              );
              // Packs made from Unity projects have them beside everything
              await removeUnityMetaFiles(extractPath, abort);
              await renameWithRetry(extractPath, bundlePath.absolute);
            } finally {
              await rm(extractPath, { recursive: true, force: true, maxRetries: 3 });
            }
            await createBundle(bundlePath);
          } else {
            bundlePath = destinationPath.join(`${fileName}${zipDelimiter}`);
            if (pathExistsSync(bundlePath)) {
              throw new Error(`${bundlePath.path} already exists`);
            }
            await rename(downloadPath.absolute, bundlePath.absolute);
            await createBundle(bundlePath);
          }

          progress(0.95, 'Saving');

          await operateOnMetadata(bundlePath, async (meta) => {
            meta.description = virtualBundle.description;
            meta.sourceUrl = virtualBundle.sourceUrl;
            meta.tags = virtualBundle.tags;
            if (virtualBundle.previewUrl && isExtracted) {
              await savePreview(virtualBundle.previewUrl, bundlePath, abort);
            }
            meta.sourceId = virtualBundle.sourceId;
            meta.sourceType = virtualBundle.sourceType;
            return true;
          });
          virtualBundles.remove(virtualBundle.$loki);
          progress(1);
          return bundlePath.path;
        } finally {
          await rm(downloadPath.absolute, { force: true });
        }
      },
      { icon: 'download', subject: id },
    );
  }

  api.updateBundle = updateBundle;
  api.importBundles = async (type, options) => {
    const importer = importers[type];
    if (importer) {
      return addTask('Importing Bundles', async (abort, progress) =>
        importer.import(abort, progress, options),
      );
    }
    throw new Error(`No Importer of type ${type}`);
  };
  api.getImportCollections = async (type) => importers[type]?.getCollections?.() ?? [];
  api.getBundles = () => getBundles(store, virtualBundles);
  api.getHomeBundles = getHomeBundles;
  api.createVirtualBundle = createVirtualBundle;
  api.getBundle = getBundle;
  api.deleteBundle = deleteBundle;
  api.convertBundleToLocal = (id) => convertBundleToLocal(store, db, id);
  api.linkBundleToFolder = linkBundleToFolder;
  api.getUnityPackages = getUnityPackages;
  api.chooseUnityPackages = () => chooseUnityPackages();
  api.unpackUnityPackages = async (files) =>
    unpackPackages(await Promise.all(files.map(readUnityPackageInfo)));
  api.unpackUnityBundle = unpackUnityBundle;
  api.downloadWithUnity = downloadWithUnity;
  api.downloadBundle = (id, extract) => downloadBundle(id, extract);
  api.moveBundle = (oldP, newP) =>
    moveBundle(resolveAssetPath(store, normalize(oldP)), resolveAssetPath(store, normalize(newP)));
  api.exportBundle = (p) =>
    addTask(`Exporting Bundle ${p}`, (a, progress) =>
      exportBundle(FilePath.fromStore(store, normalize(p)), a, progress),
    );
  api.createBundle = async (directory: string): Promise<boolean> =>
    createBundle(FilePath.fromStore(store, normalize(directory)));
}
