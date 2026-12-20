import path from 'path';
import Loki from 'lokijs';
import { statSync } from 'original-fs';
import { v4 } from 'uuid';
import { FileFormatsToFileTypes, MainIpcCallbacks, MainIpcGetter } from '../../shared/constants';
import { FilePath } from '../util';
import { pathExistsSync } from './file-system-api';

/** Name of the database collection, not to be confused with the collections of stores */
export const COLLECTIONS_TABLE = 'assetCollections';
const MAX_NAME_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 2000;

interface StoredItem {
  path: string;
  addedAt: number;
}

/** Fields that aren't known are kept, so that newer versions can add some */
interface StoredCollection {
  id: string;
  name: string;
  description?: string;
  items: StoredItem[];
  createdAt: number;
  updatedAt: number;
}

/** A message meant for whoever made the request */
export class CollectionsError extends Error {}

/** Windows paths are the same in any case */
function toPathKey(value: string) {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function checkName(name: string) {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new CollectionsError('A collection needs a name.');
  }
  if (trimmed.length > MAX_NAME_LENGTH) {
    throw new CollectionsError(`Names can be at most ${MAX_NAME_LENGTH} characters long.`);
  }
  return trimmed;
}

function toSummary(collection: StoredCollection): AssetCollectionSummary {
  return {
    id: collection.id,
    name: collection.name,
    description: collection.description || undefined,
    itemCount: collection.items?.length ?? 0,
    createdAt: collection.createdAt,
    updatedAt: collection.updatedAt,
  };
}

export type CollectionsStore = ReturnType<typeof createCollectionsStore>;

/**
 * Collections of assets, such as sounds kept for later. They are only lists of project-relative
 * paths, and never change the files themselves.
 */
export function createCollectionsStore(db: Loki, projectDir: string, onChange: () => void) {
  const getTable = () =>
    db.getCollection<StoredCollection>(COLLECTIONS_TABLE) ??
    db.addCollection<StoredCollection>(COLLECTIONS_TABLE, { unique: ['id'] });

  const all = () =>
    getTable()
      .find()
      .filter((c) => typeof c.id === 'string' && typeof c.name === 'string');

  /** By id, or by name as agents tend to remember those */
  const find = (idOrName: string) => {
    const collections = all();
    const key = idOrName.trim().toLowerCase();
    return (
      collections.find((c) => c.id === idOrName) ??
      collections.find((c) => c.name.toLowerCase() === key)
    );
  };

  const requireCollection = (idOrName: string) => {
    const collection = find(idOrName);
    if (!collection) {
      throw new CollectionsError(`There is no collection "${idOrName}".`);
    }
    return collection;
  };

  const checkUnique = (name: string, except?: StoredCollection) => {
    const key = name.toLowerCase();
    if (all().some((c) => c !== except && c.name.toLowerCase() === key)) {
      throw new CollectionsError(`There already is a collection called "${name}".`);
    }
  };

  /** Only paths inside the project, in the form the rest of main uses */
  const toProjectPath = (file: string) => {
    const relative = path.relative(projectDir, path.resolve(projectDir, path.normalize(file)));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new CollectionsError(`"${file}" is not a file in the project.`);
    }
    return relative;
  };

  const save = (collection: StoredCollection) => {
    collection.updatedAt = Date.now();
    getTable().update(collection);
    onChange();
  };

  /** Collections hold files, folders are skipped */
  const isFolder = (file: string) => {
    try {
      return statSync(path.join(projectDir, file)).isDirectory();
    } catch {
      return false;
    }
  };

  const addItems = (collection: StoredCollection, files: string[]) => {
    collection.items ??= [];
    const known = new Set(collection.items.map((item) => toPathKey(item.path)));
    const addedAt = Date.now();
    let added = 0;
    files.map(toProjectPath).forEach((file) => {
      const key = toPathKey(file);
      if (!known.has(key) && !isFolder(file)) {
        known.add(key);
        collection.items.push({ path: file, addedAt });
        added += 1;
      }
    });
    return added;
  };

  /** Entries of zip files don't exist on disk, so they are there as long as their zip file is */
  const exists = (file: string) => {
    if (pathExistsSync(new FilePath(projectDir, file))) {
      return true;
    }
    const parts = file.split(path.sep);
    const zip = parts.findIndex((part) => part.toLowerCase().endsWith('.zip'));
    return (
      zip >= 0 &&
      zip < parts.length - 1 &&
      pathExistsSync(new FilePath(projectDir, parts.slice(0, zip + 1).join(path.sep)))
    );
  };

  return {
    list: (): AssetCollectionSummary[] =>
      all()
        .map(toSummary)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),

    get: (idOrName: string): AssetCollection | null => {
      const collection = find(idOrName);
      if (!collection) {
        return null;
      }
      return {
        id: collection.id,
        name: collection.name,
        description: collection.description || undefined,
        createdAt: collection.createdAt,
        updatedAt: collection.updatedAt,
        items: (collection.items ?? []).map((item) => ({
          path: item.path,
          addedAt: item.addedAt,
          fileType: FileFormatsToFileTypes.get(path.extname(item.path).toLowerCase()),
          missing: !exists(item.path),
        })),
      };
    },

    create: (name: string, files: string[] = [], description?: string) => {
      const checked = checkName(name);
      checkUnique(checked);
      const now = Date.now();
      const collection: StoredCollection = {
        id: v4(),
        name: checked,
        description: description?.trim().slice(0, MAX_DESCRIPTION_LENGTH) || undefined,
        items: [],
        createdAt: now,
        updatedAt: now,
      };
      addItems(collection, files);
      getTable().insert(collection);
      onChange();
      return toSummary(collection);
    },

    update: (idOrName: string, changes: { name?: string; description?: string }) => {
      const collection = requireCollection(idOrName);
      if (changes.name !== undefined) {
        const checked = checkName(changes.name);
        checkUnique(checked, collection);
        collection.name = checked;
      }
      if (changes.description !== undefined) {
        collection.description =
          changes.description.trim().slice(0, MAX_DESCRIPTION_LENGTH) || undefined;
      }
      save(collection);
      return toSummary(collection);
    },

    remove: (idOrName: string) => {
      getTable().remove(requireCollection(idOrName));
      onChange();
    },

    addItems: (idOrName: string, files: string[]) => {
      const collection = requireCollection(idOrName);
      const added = addItems(collection, files);
      if (added > 0) {
        save(collection);
      }
      return added;
    },

    removeItems: (idOrName: string, files: string[]) => {
      const collection = requireCollection(idOrName);
      // Not checked against the project, so that anything stored can be removed
      const removed = new Set(files.map((file) => toPathKey(path.normalize(file))));
      const before = collection.items?.length ?? 0;
      collection.items = (collection.items ?? []).filter(
        (item) => !removed.has(toPathKey(item.path)),
      );
      const count = before - collection.items.length;
      if (count > 0) {
        save(collection);
      }
      return count;
    },
  };
}

export default function InitializeCollectionsApi(
  api: MainIpcGetter,
  apiCallbacks: MainIpcCallbacks,
  db: Loki,
  projectDir: string,
) {
  const collections = createCollectionsStore(db, projectDir, () =>
    apiCallbacks.collectionsChanged(),
  );

  api.getCollections = async () => collections.list();
  api.getCollection = async (id) => collections.get(id);
  api.createCollection = async (name, paths) => collections.create(name, paths);
  api.updateCollection = async (id, changes) => collections.update(id, changes);
  api.deleteCollection = async (id) => collections.remove(id);
  api.addToCollection = async (id, paths) => collections.addItems(id, paths);
  api.removeFromCollection = async (id, paths) => collections.removeItems(id, paths);

  return collections;
}
