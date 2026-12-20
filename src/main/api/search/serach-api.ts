import { createHash } from 'crypto';
import { stat } from 'fs/promises';
import path, { basename, normalize } from 'path';
import '@orama/plugin-qps';
import log from 'electron-log/main';
import Store from 'electron-store';
import Loki from 'lokijs';
import { FileHasher, FilePath, getProjectDir, walkLimit } from 'main/util';
import { stringSimilarity } from 'string-similarity-js';
import {
  BundleMetaFile,
  StoreSchema,
  FileFormatsToFileTypes,
  MetaFileExtension,
  FileType,
  MainIpcGetter,
  similarSoundsPrefix,
} from '../../../shared/constants';
import { addTask } from '../../managers/task-manager';
import { getVirtualBundles, tryGetBundleEntryFromFolderPath } from '../bundles-api';
import {
  forAllAssetsIn,
  forAllAssetsInProject,
  getMetadata,
  getMetaId,
  operateOnMetadata,
  pathStat,
} from '../file-system-api';
import { getSetting } from '../settings';
import { generate, model } from './EmbeddingsService';
import {
  search,
  initialize as initializeOrama,
  remove,
  index,
  clearDatabase,
  hasIndex,
  loadIndex,
  persistIndex,
} from './Orama';
import { findSounds, findSoundsLike, mixSounds, RankedEntry, rankSounds } from './sound-results';

/** How many text results are ranked together with sounds, more if a later page needs them */
const MIXED_TEXT_RESULTS = 500;

/** Splits a path into words on separators, case changes and between letters and numbers */
export function getPathKeywords(filePath: string) {
  return filePath
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
    .join(' ');
}

export async function removeIndex(filePath: FilePath) {
  await remove(filePath);
}

/**
 * Updates a file in the Orama index from a given file path.
 * If the file is part of a bundle, the bundle information is also updated.
 * @param {string} filePath - The path to the file to update.
 */
export async function updateFileFromPath(projectDir: string, id: string, bundle?: BundleInfo) {
  const ext = path.extname(id).toLowerCase();
  const meta = bundle?.isVirtual ? undefined : await getMetadata(new FilePath(projectDir, id));

  const entry: SearchEntrySchema = {
    id,
    filename: bundle?.isVirtual ? bundle.name : basename(id),
    description: meta?.description ?? '',
    path: id,
    keywords: getPathKeywords(bundle?.isVirtual ? bundle.name : id),
    fileType: FileFormatsToFileTypes.get(ext),
    // The search plugin fails on fields that no entry has, so this can't be undefined
    tags: meta?.tags ?? bundle?.bundle?.tags ?? [],
    bundleId: bundle?.id || '',
    embeddings: meta?.embeddings?.data,
    isArchived: false,
    isVirtual: bundle?.isVirtual ?? false,
    virtualPreview: bundle?.previewUrl,
  };

  if (bundle) {
    if (bundle.bundle?.description && !entry.description) {
      entry.description = bundle.bundle.description ?? '';
    }

    if (id === bundle.id) {
      entry.fileType = FileType.Bundle;
    }
  }
  await index(entry);
}

export async function InitializeGlobalSearchApi() {
  await initializeOrama();
}

export function embeddingsOutOfDate(metadata: AnyMetadata) {
  if (metadata.embeddings) {
    if (metadata.description) {
      const hash = createHash('md5').update(metadata.description).digest('hex');
      return hash !== metadata.embeddings.hash || model !== metadata.embeddings.model;
    }

    return true;
  }

  return false;
}

/** Update embeddings only if they are outdated or missing */
export async function updateFileEmbeddings(filePath: FilePath) {
  const metadata = await getMetadata(filePath);
  if (metadata !== null) {
    if (metadata.embeddings) {
      if (embeddingsOutOfDate(metadata)) {
        if (metadata.description) {
          await generateFileEmbeddings(filePath);
          log.log(`Updated Out Of Date Embeddings on ${filePath.path}`);
        } else {
          await operateOnMetadata(filePath, async (meta) => {
            meta.embeddings = undefined;
            return true;
          });
          log.log(`Removed Embeddings on ${filePath.path}`);
        }
      }
    } else if (metadata.description) {
      await generateFileEmbeddings(filePath);
      log.log(`Generated Missing Embeddings on ${filePath.path}`);
    }
  }
}

/** Force generate the embeddings */
export async function generateFileEmbeddings(filePath: FilePath) {
  return operateOnMetadata(filePath, async (meta) => {
    if (meta.description) {
      const embeddings = await generate(meta.description);
      meta.embeddings = {
        hash: createHash('md5').update(meta.description).digest('hex'),
        data: embeddings,
        model,
      };
      return true;
    }
    return false;
  });
}

export function InitializeSearchApi(
  api: MainIpcGetter,
  store: Store<StoreSchema>,
  db: Loki,
  registry: FileLoaderRegistry,
) {
  async function generateEmbeddings(filePath: FilePath, abort: AbortSignal, fireEvents: boolean) {
    const destinationStat = await stat(filePath.absolute);
    if (destinationStat.isDirectory()) {
      forAllAssetsIn(
        filePath,
        async (asset) => {
          await generateEmbeddings(filePath.with(asset.path), abort, fireEvents);
        },
        true,
        abort,
      );

      return null;
    }

    return generateFileEmbeddings(filePath);
  }

  function generateMissingEmbeddings() {
    const projectDir = getProjectDir(store);
    if (!projectDir) return Promise.reject();
    return addTask('Generating Missing Embeddings', async (a) => {
      await forAllAssetsInProject(
        store,
        async (file) => {
          const meta = await getMetadata(new FilePath(projectDir, file.path));
          if (meta && meta.description && !meta.embeddings) {
            await generateEmbeddings(new FilePath(projectDir, file.path), a, true);
          }
        },
        true,
      );
    });
  }

  /** Identifies what the index is built from. Taken before building, so later changes invalidate it */
  let cacheHash = new FileHasher();

  async function registerFileIndexHashing({
    projectDir,
  }: FileIndexerParams): ReturnType<FileIndexingHandler> {
    const hasher = new FileHasher();
    cacheHash = hasher;
    const virtualBundles = db.getCollection<VirtualBundle>('bundles');
    virtualBundles.find().forEach((b) => {
      hasher.add(b.id, b.meta.revision ?? 0, b.meta.updated ?? 0);
    });
    return async (node) => {
      // Not indexed
      if (node.isArchived) {
        return;
      }
      // Most assets have no metadata, so it alone doesn't show which were added or removed
      hasher.add(node.path);
      // The walk saw from the folder's listing that there is none
      if (node.hasMetadata === false) {
        return;
      }
      try {
        const filePath = new FilePath(projectDir, node.path);
        // The walk doesn't read stats, but tells folders from files. It skips zip files.
        const metaPath = node.isDirectory
          ? filePath.join(BundleMetaFile)
          : filePath.with(`${node.path}.${MetaFileExtension}`);
        const metaStats = await walkLimit(() => stat(metaPath.absolute));
        hasher.add(node.path, metaStats.size, metaStats.mtimeMs);
      } catch {
        // empty
      }
    };
  }

  async function registerVectorIndexing({
    projectDir,
    abort,
    progress,
    force,
  }: FileIndexerParams): ReturnType<FileIndexingHandler> {
    if (!force) {
      try {
        if (hasIndex(projectDir, cacheHash.hash)) {
          progress(0, 'Loading saved index');
          await loadIndex(projectDir, cacheHash.hash, abort);
          log.log('Search index loaded from disk');
          return undefined;
        }
        log.log(`No saved search index for ${cacheHash.hash}, building it`);
      } catch (error) {
        log.error('Could not load the saved search index, building it', error);
      }
    }

    if (abort.aborted) {
      return undefined;
    }
    // Could hold removed files, or those of another project
    await clearDatabase();
    const virtualBundles = db.getCollection<VirtualBundle>('bundles');
    // eslint-disable-next-line no-restricted-syntax
    for await (const bundle of await getVirtualBundles(virtualBundles)) {
      await updateFileFromPath(projectDir, bundle.id, bundle);
      if (abort.aborted) {
        break;
      }
    }

    return async (node) => {
      if (node.isArchived) {
        return;
      }
      await updateFileEmbeddings(new FilePath(projectDir, node.path));
      let bundle: BundleInfo | undefined;
      if (node.bundlePath) {
        bundle =
          (await tryGetBundleEntryFromFolderPath(new FilePath(projectDir, node.bundlePath))) ??
          undefined;
      }
      await updateFileFromPath(projectDir, node.path, bundle);
    };
  }

  // Index files for searching
  registry.registerPre(registerFileIndexHashing);
  registry.register(registerVectorIndexing);
  const indexedProject = getProjectDir(store) ?? '';
  registry.registerPost(() => persistIndex(indexedProject, cacheHash.hash));

  // Orama IPC Handlers
  api.generateEmbeddings = (asset) =>
    addTask(`Generating Embeddings ${asset}`, async (a, p) => {
      await generateEmbeddings(FilePath.fromStore(store, asset), a, true);
    });
  api.generateMissingEmbeddings = () => generateMissingEmbeddings();
  api.canGenerateEmbeddings = async (assetPath) => {
    const metadata = await getMetadata(FilePath.fromStore(store, assetPath));
    return !!metadata?.description;
  };

  /** The results of one page, and how many there are on all pages */
  async function searchAll(
    query: string,
    typeFilter: FileType[],
    page: number,
    bySound: boolean,
  ): Promise<{ ranked: RankedEntry[]; count: number }> {
    const pageSize = getSetting(store, 'searchResultsPerPage');
    const getPage = (ranked: RankedEntry[]) => ranked.slice(page * pageSize, (page + 1) * pageSize);

    if (bySound || query.startsWith(similarSoundsPrefix)) {
      const ranked = rankSounds(
        query.startsWith(similarSoundsPrefix)
          ? await findSoundsLike(normalize(query.slice(similarSoundsPrefix.length)))
          : await findSounds(query, true),
      );
      return { ranked: getPage(ranked), count: ranked.length };
    }

    const includesAudio = typeFilter.length === 0 || typeFilter.includes(FileType.Audio);
    const sounds = includesAudio ? await findSounds(query) : [];
    if (sounds.length === 0) {
      const { hits, count } = await search(store, query, typeFilter, page);
      return {
        ranked: hits.map(({ document: entry, score }) => ({ entry, score })),
        count,
      };
    }
    const limit = Math.max(MIXED_TEXT_RESULTS, (page + 1) * pageSize);
    const { hits, count } = await search(store, query, typeFilter, 0, limit);
    const onlyAudio = typeFilter.length === 1;
    const ranked = mixSounds(hits, sounds, onlyAudio);
    return { ranked: getPage(ranked), count: count + ranked.length - hits.length };
  }

  api.search = async (query, typeFilter, page, bySound) => {
    const { ranked, count } = await searchAll(query, typeFilter, page, !!bySound);
    return {
      nodes: ranked.map(({ entry, score, soundSimilarity }) => ({
        ...entry,
        tags:
          entry.tags
            ?.map((t) => ({ tag: t, score: stringSimilarity(t, query) }))
            .sort((a, b) => b.score - a.score)
            .map((t) => t.tag) ?? [],
        score,
        soundSimilarity,
      })),
      count,
      pageSize: getSetting(store, 'searchResultsPerPage'),
    };
  };
}
