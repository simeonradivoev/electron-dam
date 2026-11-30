/* eslint-disable no-await-in-loop */
import { existsSync } from 'fs';
import path, { normalize } from 'path';
import { getMetaId, operateOnMetadata } from 'main/api/file-system-api';
import { StoredFileError } from 'main/storage/json-file';
import { getProjectPath, MigrationContext } from 'main/storage/project-migrations';
import { FilePath } from 'main/util';

/** Before 1.0.0 tags were in the database, under an absolute path or the id of a virtual bundle */
interface TaggedFile {
  path?: string;
  tags?: string[];
}

function getTaggedFiles(db: Loki) {
  return (db.getCollection<TaggedFile>('files')?.find() ?? []).filter(
    (file) => Array.isArray(file.tags) && file.tags.length > 0,
  );
}

async function migrateFile(
  file: TaggedFile,
  { db, projectDir, backup, log }: MigrationContext,
): Promise<boolean> {
  if (!file.path) {
    return false;
  }

  const virtualBundles = db.getCollection<VirtualBundle>('bundles');
  const virtualBundle = virtualBundles?.findOne({ id: file.path });
  if (virtualBundle) {
    if (!virtualBundle.tags) {
      virtualBundle.tags = [...file.tags!];
      virtualBundles.update(virtualBundle);
    }
    return true;
  }

  const absolutePath = normalize(file.path);
  const projectPath = path.isAbsolute(absolutePath)
    ? getProjectPath(projectDir, absolutePath)
    : undefined;
  if (!projectPath || !existsSync(absolutePath)) {
    return false;
  }

  const filePath = new FilePath(projectDir, projectPath);
  const metaPath = await getMetaId(filePath);
  if (!existsSync(metaPath.absolute) && metaPath.path === filePath.join('bundle.json').path) {
    // Adding metadata would turn the folder into a bundle
    return false;
  }

  await backup(metaPath.absolute);
  try {
    await operateOnMetadata(filePath, async (meta) => {
      // Projects were opened for months without this running, so existing tags are the newer ones.
      // Adding to them would bring back tags that were removed since.
      if (meta.tags) {
        return false;
      }
      meta.tags = [...file.tags!];
      return true;
    });
  } catch (error) {
    if (!(error instanceof StoredFileError)) {
      throw error;
    }
    log('Could not migrate tags', error);
    return false;
  }
  return true;
}

export function isNeeded({ db }: MigrationContext) {
  return getTaggedFiles(db).length > 0;
}

/** Entries that can't be migrated, like files that are gone, are kept in the database */
export async function up(context: MigrationContext) {
  const { db, signal, progress, log } = context;
  const collection = db.getCollection<TaggedFile>('files');
  const files = getTaggedFiles(db);
  let migrated = 0;
  for (let i = 0; i < files.length; i += 1) {
    signal.throwIfAborted();
    if (await migrateFile(files[i], context)) {
      collection.remove(files[i] as TaggedFile & LokiObj);
      migrated += 1;
    }
    progress((i + 1) / files.length);
  }
  log(`Migrated the tags of ${migrated} files, kept ${files.length - migrated}`);
}
