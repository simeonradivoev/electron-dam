import fs, { createReadStream, createWriteStream, existsSync } from 'fs';
import { readdir, rename, rm } from 'fs/promises';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import zlib from 'zlib';
import {
  create,
  insert,
  search as oramaSearch,
  Results,
  update,
  getByID,
  count,
  remove as oramaRemove,
  SearchParams,
  AnySchema,
  SearchableType,
  load,
  save,
} from '@orama/orama';
import { persist, restore, restoreFromFile } from '@orama/plugin-data-persistence';
import { pluginQPS } from '@orama/plugin-qps';
import log from 'electron-log/main';
import ElectronStore from 'electron-store';
import { FilePath, mkdirs } from 'main/util';
import { number } from 'zod/v3';
import { FileType, StoreSchema } from '../../../shared/constants';
import { forAllAssetsInProject } from '../file-system-api';
import { getSetting } from '../settings';
import { generate } from './EmbeddingsService';

const SearchSchema: { [K in keyof SearchEntrySchema]: SearchableType | AnySchema } = {
  filename: 'string',
  description: 'string',
  path: 'string',
  fileType: 'string',
  bundleId: 'string',
  embeddings: 'vector[384]',
  tags: 'string[]',
  keywords: 'string',
  id: 'string',
  isArchived: 'boolean',
  isVirtual: 'boolean',
};

export interface IndexSchema {
  tags?: string[];
  description?: string;
  embeddings?: { data: number[] };
}

let db: ReturnType<typeof create<typeof SearchSchema>>;
const indexName = 'orama-index';
/** Bump when the schema or indexed contents change so that cached indexes get rebuilt */
const indexVersion = 3;

/** What each indexed asset and virtual bundle was built from, by id. Tells which have changed */
export type IndexSignatures = Map<string, string>;

function getIndexPath(projectDir: string) {
  return path.join(projectDir, '.cache', `searchIndex-v${indexVersion}.json`);
}

export async function initialize() {
  await createDatabase();
}

function isEmpty(): boolean {
  return db ? count(db) <= 0 : true;
}

async function clearOldIndexes(current: string) {
  const cacheFolder = path.dirname(current);
  const files = await readdir(cacheFolder, { withFileTypes: true });
  await Promise.all(
    files
      .filter(
        (file) =>
          file.isFile() &&
          file.name.startsWith('searchIndex') &&
          file.name !== path.basename(current),
      )
      .map(async (file) => {
        await rm(path.join(cacheFolder, file.name));
        log.log('Removed Old Search Index ', file.name);
      }),
  );
}

export function hasIndex(projectDir: string) {
  return existsSync(getIndexPath(projectDir));
}

/** Returns the signatures it was saved with */
export async function loadIndex(projectDir: string, abort: AbortSignal): Promise<IndexSignatures> {
  const gunzip = zlib.createGunzip();
  // Decodes characters that are split between chunks
  gunzip.setEncoding('utf-8');
  const chunks: string[] = [];
  await pipeline(createReadStream(getIndexPath(projectDir)), gunzip, async (source) => {
    // eslint-disable-next-line no-restricted-syntax
    for await (const chunk of source) {
      chunks.push(chunk as string);
    }
  });
  const data = JSON.parse(chunks.join(''));
  const signatures: IndexSignatures = new Map(data.signatures);
  // The index is shared, and another project could be open by now
  if (!abort.aborted) {
    load(db, data.index);
  }
  return signatures;
}

/** Failing to save isn't an error, the index is built again the next time */
export async function persistIndex(projectDir: string, signatures: IndexSignatures) {
  const cacheFilePath = getIndexPath(projectDir);
  // Renamed once complete, as the app could be closed while writing
  const temporaryPath = `${cacheFilePath}.tmp`;

  try {
    const jsonString = JSON.stringify({ signatures: [...signatures], index: save(db) });
    mkdirs(new FilePath(projectDir, '.cache'));
    await pipeline(
      Readable.from([jsonString]),
      zlib.createGzip(),
      createWriteStream(temporaryPath),
    );
    await rename(temporaryPath, cacheFilePath);
    log.log('Search index saved to disk');
    await clearOldIndexes(cacheFilePath);
  } catch (error) {
    log.error('Could not save the search index to disk', error);
  }
}

export async function clearDatabase() {
  log.log('Clearing Orama index by creating empty one...');
  await createDatabase();
}

async function destroyPreviousIndex(destinationPath: string) {
  await fs.promises.rm(path.join(destinationPath, `${indexName}.dpack`));
  log.log('Removed previous Orama index from disk');
}

export async function removeById(id: string) {
  await oramaRemove(db, id);
}

export async function remove(file: FilePath) {
  await removeById(file.path);
}

export async function index(entry: SearchEntrySchema) {
  const existing = getByID(db, entry.id);
  if (existing) {
    await update(db, entry.id, entry);
  } else {
    await insert(db, entry);
  }
}

export function getEntry(id: string): SearchEntrySchema | undefined {
  return getByID(db, id) as unknown as SearchEntrySchema | undefined;
}

export function getAllEntries(): SearchEntrySchema[] {
  return Object.values(db.documentsStore.getAll(db.data.docs)) as unknown as SearchEntrySchema[];
}

/** Null while the embedding model is loading or if it is unavailable */
async function generateQueryVector(query: string) {
  try {
    return await generate(query);
  } catch (error) {
    log.warn('Could not embed search query, falling back to text search', error);
    return null;
  }
}

export async function search(
  store: ElectronStore<StoreSchema>,
  query: string,
  typeFilter: FileType[],
  page: number,
  limit: number = getSetting(store, 'searchResultsPerPage'),
): Promise<Results<SearchEntrySchema>> {
  if (!db) {
    throw new Error('Orama DB not initialized');
  }

  if (isEmpty()) {
    return { hits: [], count: 0, elapsed: { raw: 0, formatted: '0ms' } };
  }

  // Generate embedding for the query
  const vector = await generateQueryVector(query);

  const options: SearchParams<any, SearchEntrySchema> = {
    term: query,
    properties: ['path', 'keywords', 'fileType', 'tags', 'description'],
    ...(vector
      ? {
          mode: 'hybrid',
          vector: { value: vector, property: 'embeddings' },
          similarity: 0.8, // Adjust as needed
        }
      : { mode: 'fulltext' }),
    limit,
    offset: limit * page,
  };
  if (typeFilter.length > 0) {
    options.where = { fileType: typeFilter };
  }

  return oramaSearch(db, options);
}

async function createDatabase() {
  db = create<typeof SearchSchema>({
    schema: SearchSchema,
    plugins: [pluginQPS() as any],
    id: 'Search Database',
  });
}

export function InitializeOrama() {}
