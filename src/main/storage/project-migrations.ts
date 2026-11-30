/* eslint-disable no-await-in-loop */
import { existsSync } from 'fs';
import { copyFile, mkdir } from 'fs/promises';
import path from 'path';
import type Loki from 'lokijs';
import { Format, StoredData } from './formats';

/** Files in it end with .bak so that they are never mistaken for metadata of the project */
export const BACKUP_FOLDER = '.dam-backup';

export interface MigrationContext {
  db: Loki;
  projectDir: string;
  signal: AbortSignal;
  log: (message: string, ...details: unknown[]) => void;
  progress: (progress: number) => void;
  /** Keeps a copy of a project file. Call before changing it. */
  backup: (absolutePath: string) => Promise<void>;
}

export interface ProjectMigration {
  /** The file name. Recorded in the project, so it must never change. */
  name: string;
  /** Anything to do in this project? Otherwise it's recorded as applied without a backup. */
  isNeeded: (context: MigrationContext) => boolean | Promise<boolean>;
  /** Must be safe to run again after it failed part way */
  up: (context: MigrationContext) => Promise<void>;
}

interface AppliedMigration {
  name: string;
  appliedAt: string;
}

interface StoredFormat {
  name: string;
  version: number;
}

const VIRTUAL_BUNDLES = 'virtual-bundles';

/** Absolute paths outside of the project have no relative path */
export function getProjectPath(projectDir: string, absolutePath: string): string | undefined {
  const relative = path.relative(projectDir, absolutePath);
  const outside = relative.split(path.sep)[0] === '..' || path.isAbsolute(relative);
  return relative && !outside ? relative : undefined;
}

export function saveDatabase(db: Loki) {
  return new Promise<void>((resolve, reject) => {
    db.saveDatabase((error) => (error ? reject(error) : resolve()));
  });
}

function getStateCollection<T extends object>(db: Loki, name: string) {
  return db.getCollection<T>(name) ?? db.addCollection<T>(name, { unique: ['name' as keyof T] });
}

function getVirtualBundleVersion(db: Loki) {
  return db.getCollection<StoredFormat>('formats')?.findOne({ name: VIRTUAL_BUNDLES })?.version;
}

function upgradeVirtualBundles(db: Loki, format: Format) {
  const bundles = db.getCollection<StoredData>('bundles');
  const from = getVirtualBundleVersion(db);
  bundles?.find().forEach((record) => {
    const { $loki, meta, ...data } = record;
    bundles.update({ ...format.upgrade(data, from ?? 1, false), $loki, meta });
  });

  const formats = getStateCollection<StoredFormat>(db, 'formats');
  const stored = formats.findOne({ name: VIRTUAL_BUNDLES });
  if (stored) {
    stored.version = format.version;
    formats.update(stored);
  } else {
    formats.insert({ name: VIRTUAL_BUNDLES, version: format.version });
  }
}

/**
 * Brings a project up to date before it's opened. The database is only saved after each step that
 * succeeded, so a failed step runs again the next time. Which steps ran is recorded in the project
 * itself. The app version in it can't be used, older versions set it without migrating anything.
 * @returns if anything was recorded or changed
 */
export async function migrateProject(
  options: Omit<MigrationContext, 'backup'> & {
    migrations: ProjectMigration[];
    bundleFormat: Format;
  },
): Promise<boolean> {
  const { db, projectDir, migrations, bundleFormat, signal, log, progress } = options;
  const applied = new Set(
    db
      .getCollection<AppliedMigration>('migrations')
      ?.find()
      .map((m) => m.name),
  );

  const known = new Set(migrations.map((m) => m.name));
  const unknown = Array.from(applied).filter((name) => !known.has(name));
  if (unknown.length > 0 || (getVirtualBundleVersion(db) ?? 1) > bundleFormat.version) {
    throw new Error(
      'This project was opened by a newer version of the app. Update the app to open it.',
    );
  }

  const pending = migrations.filter((m) => !applied.has(m.name));
  const upgradeBundles = (getVirtualBundleVersion(db) ?? 1) < bundleFormat.version;
  if (pending.length === 0 && !upgradeBundles) {
    return false;
  }

  const backupFolder = path.join(
    projectDir,
    BACKUP_FOLDER,
    new Date().toISOString().replaceAll(/[:.]/g, '-'),
  );
  const backup = async (absolutePath: string) => {
    const projectPath = getProjectPath(projectDir, absolutePath);
    if (!projectPath) {
      throw new Error(`${absolutePath} is not part of the project`);
    }
    const destination = path.join(backupFolder, `${projectPath}.bak`);
    if (existsSync(absolutePath) && !existsSync(destination)) {
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(absolutePath, destination);
    }
  };
  const backupDatabase = () => backup(path.join(projectDir, path.basename(db.filename)));

  for (let i = 0; i < pending.length; i += 1) {
    signal.throwIfAborted();
    const migration = pending[i];
    const context: MigrationContext = {
      db,
      projectDir,
      signal,
      log,
      progress: (p) => progress((i + p) / pending.length),
      backup,
    };
    if (await migration.isNeeded(context)) {
      log(`Running migration ${migration.name}`);
      await backupDatabase();
      await migration.up(context);
      log(`Finished migration ${migration.name}, the backup is in ${backupFolder}`);
    }
    getStateCollection<AppliedMigration>(db, 'migrations').insert({
      name: migration.name,
      appliedAt: new Date().toISOString(),
    });
    await saveDatabase(db);
  }

  // Last, so that migrations see virtual bundles in the format they were written for
  if (upgradeBundles) {
    if (db.getCollection('bundles')?.count()) {
      await backupDatabase();
    }
    upgradeVirtualBundles(db, bundleFormat);
    await saveDatabase(db);
  }
  progress(1);
  return true;
}
