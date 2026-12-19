import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  watch,
  writeFileSync,
} from 'fs';
import { open } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { test, expect } from '@playwright/test';
import Loki from 'lokijs';
import { Format, StoredData } from '../../main/storage/formats';
import {
  isTempFile,
  NewerFileError,
  readStoredFile,
  UnreadableFileError,
  writeFileAtomic,
  writeStoredFile,
} from '../../main/storage/json-file';
import {
  BACKUP_FOLDER,
  getProjectPath,
  migrateProject,
  ProjectMigration,
} from '../../main/storage/project-migrations';
import { migrateSettings } from '../../main/storage/settings-migrations';

/** Made up formats, so that the system is tested even while no real format has changed yet */
const first = new Format([]);
const third = new Format([
  ({ label, ...data }) => ({ ...data, title: label }),
  (data) => ({ ...data, title: [data.title] }),
]);

let dir: string;

test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'electron-dam-storage-'));
});

test.afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test.describe('Formats', () => {
  test('Upgrades from any older version and keeps unknown fields', () => {
    expect(third.upgrade({ label: 'a', other: 1 })).toEqual({
      title: ['a'],
      other: 1,
      formatVersion: 3,
    });
    expect(third.upgrade({ title: 'a', formatVersion: 2 })).toEqual({
      title: ['a'],
      formatVersion: 3,
    });
  });

  test('Upgrading again changes nothing, and the original is not modified', () => {
    const original = { label: 'a', nested: { b: 1 } };
    const upgraded = third.upgrade(original);
    expect(third.upgrade(upgraded)).toEqual(upgraded);
    expect(original).toEqual({ label: 'a', nested: { b: 1 } });
  });

  test('Leaves newer data alone', () => {
    const newer = { something: 'else', formatVersion: 4 };
    expect(third.isNewer(newer)).toBe(true);
    expect(third.upgrade(newer)).toEqual(newer);
  });

  test('The first format adds nothing', () => {
    expect(first.stamp({ a: 1 })).toEqual({ a: 1 });
  });
});

test.describe('Files', () => {
  test('Reading upgrades without writing, writing saves the new version', async () => {
    const file = path.join(dir, 'a.dam');
    writeFileSync(file, '{"label":"a"}');
    const data = await readStoredFile(file, third);
    expect(data).toEqual({ title: ['a'], formatVersion: 3 });
    expect(readFileSync(file, 'utf8')).toBe('{"label":"a"}');

    await writeStoredFile(file, third, data!);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ title: ['a'], formatVersion: 3 });
    expect(readdirSync(dir)).toEqual(['a.dam']);
  });

  test('Recognizes the temporary files it writes, so the file watcher can skip them', async () => {
    const seen = new Set<string>();
    const watcher = watch(dir, (_, name) => name && seen.add(name));
    try {
      await writeFileAtomic(path.join(dir, 'a.wav.dam'), '{}');
      await expect.poll(() => [...seen].filter((name) => name !== 'a.wav.dam').length).toBe(1);
    } finally {
      watcher.close();
    }
    expect([...seen].filter((name) => !isTempFile(name))).toEqual(['a.wav.dam']);
    expect(isTempFile('notes.tmp')).toBe(false);
  });

  test('Tells missing, empty and unreadable files apart', async () => {
    const file = path.join(dir, 'a.dam');
    expect(await readStoredFile(file, first)).toBeNull();
    writeFileSync(file, ' \n');
    expect(await readStoredFile(file, first)).toEqual({});
    writeFileSync(file, '\uFEFF{"a":1}');
    expect(await readStoredFile(file, first)).toEqual({ a: 1 });
    for (const damaged of ['{"a":', 'null', '[1]', '"text"', '\0\0\0\0']) {
      writeFileSync(file, damaged);
      // eslint-disable-next-line no-await-in-loop
      await expect(readStoredFile(file, first)).rejects.toThrow(UnreadableFileError);
    }
  });

  test('Never writes over newer data', async () => {
    const file = path.join(dir, 'a.dam');
    writeFileSync(file, '{"formatVersion":9}');
    const data = await readStoredFile(file, third);
    await expect(writeStoredFile(file, third, data!)).rejects.toThrow(NewerFileError);
    expect(readFileSync(file, 'utf8')).toBe('{"formatVersion":9}');
  });

  test('Writes while the file is being read', async () => {
    const file = path.join(dir, 'a.dam');
    writeFileSync(file, '{}');
    const reader = await open(file, 'r');
    setTimeout(() => reader.close(), 100);
    await writeFileAtomic(file, '{"a":1}');
    expect(readFileSync(file, 'utf8')).toBe('{"a":1}');
  });

  test('A failed write leaves no temporary file', async () => {
    const folder = path.join(dir, 'missing');
    await expect(writeFileAtomic(path.join(folder, 'a.dam'), '{}')).rejects.toThrow();
    // A folder can't be replaced with a file
    await expect(writeFileAtomic(dir, '{}')).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
    expect(
      readdirSync(path.dirname(dir)).filter((name) => name.startsWith(`${path.basename(dir)}.`)),
    ).toEqual([]);
  });

  test('Parallel writes leave one complete file', async () => {
    const file = path.join(dir, 'a.dam');
    const contents = Array.from({ length: 20 }, (_, i) =>
      JSON.stringify({ i, text: 'x'.repeat(i) }),
    );
    await Promise.all(contents.map((c) => writeFileAtomic(file, c)));
    expect(contents).toContain(readFileSync(file, 'utf8'));
    expect(readdirSync(dir)).toEqual(['a.dam']);
  });
});

test.describe('Settings', () => {
  const format = new Format([({ old, ...data }) => ({ ...data, renamed: old })], 'settingsVersion');

  test('Upgrades once and keeps the previous file', async () => {
    const file = path.join(dir, 'config.json');
    writeFileSync(file, '{"old":"value","projectDirectory":"D:\\\\Assets"}');
    expect(await migrateSettings(file, format)).toBe(true);
    const upgraded = readFileSync(file, 'utf8');
    expect(JSON.parse(upgraded)).toEqual({
      renamed: 'value',
      projectDirectory: 'D:\\Assets',
      settingsVersion: 2,
    });
    expect(JSON.parse(readFileSync(`${file}.v1.bak`, 'utf8')).old).toBe('value');

    expect(await migrateSettings(file, format)).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe(upgraded);
  });

  test('Leaves missing, damaged and newer settings alone', async () => {
    const file = path.join(dir, 'config.json');
    expect(await migrateSettings(file, format)).toBe(false);
    for (const contents of ['{"old":', '{"settingsVersion":9}']) {
      writeFileSync(file, contents);
      // eslint-disable-next-line no-await-in-loop
      expect(await migrateSettings(file, format)).toBe(false);
      expect(readFileSync(file, 'utf8')).toBe(contents);
    }
    expect(readdirSync(dir)).toEqual(['config.json']);
  });
});

test.describe('Project migrations', () => {
  const getDatabasePath = () => path.join(dir, 'dam-database.db');

  const loadDatabase = () =>
    new Promise<Loki>((resolve, reject) => {
      const db = new Loki(getDatabasePath(), { autosave: false });
      db.loadDatabase(undefined, (error) => (error ? reject(error) : resolve(db)));
    });

  const migrate = async (
    migrations: ProjectMigration[],
    bundleFormat = first,
    signal = new AbortController().signal,
  ) => {
    const db = await loadDatabase();
    const changed = await migrateProject({
      db,
      projectDir: dir,
      migrations,
      bundleFormat,
      signal,
      log: () => {},
      progress: () => {},
    });
    return { db, changed };
  };

  const insert = (value: string): ProjectMigration['up'] => {
    return async ({ db }) => {
      (db.getCollection('values') ?? db.addCollection('values')).insert({ value });
    };
  };

  const step = (name: string, up = insert(name)): ProjectMigration => ({
    name,
    isNeeded: () => true,
    up,
  });

  const getValues = async () =>
    (await loadDatabase())
      .getCollection('values')
      ?.find()
      .map((v) => v.value);

  const getBackups = () =>
    existsSync(path.join(dir, BACKUP_FOLDER))
      ? readdirSync(path.join(dir, BACKUP_FOLDER), { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name)
      : [];

  test('Runs each one once and in order, also when ones are added later', async () => {
    expect((await migrate([step('01'), step('02')])).changed).toBe(true);
    expect(await getValues()).toEqual(['01', '02']);
    const saved = readFileSync(getDatabasePath(), 'utf8');
    expect((await migrate([step('01'), step('02')])).changed).toBe(false);
    expect(readFileSync(getDatabasePath(), 'utf8')).toBe(saved);
    await migrate([step('01'), step('02'), step('03')]);
    expect(await getValues()).toEqual(['01', '02', '03']);
  });

  test('Runs in projects that older versions wrongly marked as migrated', async () => {
    writeFileSync(getDatabasePath(), JSON.stringify({ collections: [], name: '1.1.1' }));
    await migrate([step('01')]);
    expect(await getValues()).toEqual(['01']);
  });

  test('Continues from the failed one without saving what it did', async () => {
    const failing = step('02', async (context) => {
      await insert('partial')(context);
      throw new Error('Disk is full');
    });
    await expect(migrate([step('01'), failing, step('03')])).rejects.toThrow('Disk is full');
    expect(await getValues()).toEqual(['01']);
    await migrate([step('01'), step('02'), step('03')]);
    expect(await getValues()).toEqual(['01', '02', '03']);
  });

  test('Stops when canceled', async () => {
    const controller = new AbortController();
    const canceling = step('01', async (context) => {
      await insert('01')(context);
      controller.abort();
    });
    await expect(migrate([canceling, step('02')], first, controller.signal)).rejects.toThrow();
    expect(await getValues()).toEqual(['01']);
  });

  test('Backs up only when something is going to change', async () => {
    await migrate([]);
    await migrate([{ ...step('01'), isNeeded: () => false }]);
    const before = readFileSync(getDatabasePath(), 'utf8');
    expect(getBackups()).toEqual([]);

    writeFileSync(path.join(dir, 'a.dam'), '{"label":"a"}');
    await migrate([
      step('01'),
      step('02', async ({ backup }) => {
        await backup(path.join(dir, 'a.dam'));
        await backup(path.join(dir, 'missing.dam'));
        await expect(backup(path.join(dir, '..', 'a.dam'))).rejects.toThrow('not part of');
      }),
    ]);
    expect(getBackups().sort()).toEqual(['a.dam.bak', 'dam-database.db.bak']);
    const [folder] = readdirSync(path.join(dir, BACKUP_FOLDER));
    expect(readFileSync(path.join(dir, BACKUP_FOLDER, folder, 'dam-database.db.bak'), 'utf8')).toBe(
      before,
    );
  });

  test('Refuses projects of newer versions without changing them', async () => {
    await migrate([step('01'), step('02')]);
    const saved = readFileSync(getDatabasePath(), 'utf8');
    await expect(migrate([step('01')])).rejects.toThrow('newer version');
    expect(readFileSync(getDatabasePath(), 'utf8')).toBe(saved);
  });

  test('Refuses a damaged database without changing it', async () => {
    writeFileSync(getDatabasePath(), '{"collections": [');
    await expect(migrate([step('01')])).rejects.toBeTruthy();
    expect(readFileSync(getDatabasePath(), 'utf8')).toBe('{"collections": [');
  });

  test('Upgrades virtual bundles once', async () => {
    const db = await loadDatabase();
    db.addCollection<StoredData>('bundles', { unique: ['id'] }).insert([
      { id: 'a', label: 'A', custom: 1 },
      { id: 'b', label: 'B' },
    ]);
    await new Promise((resolve) => db.saveDatabase(resolve));

    await migrate([], third);
    const expected = [
      { id: 'a', title: ['A'], custom: 1 },
      { id: 'b', title: ['B'] },
    ];
    const getBundles = async () =>
      (await loadDatabase()).getCollection('bundles').chain().data({ removeMeta: true });
    expect(await getBundles()).toEqual(expected);
    expect((await loadDatabase()).getCollection('bundles').by('id', 'b')).toBeTruthy();
    expect(getBackups()).toEqual(['dam-database.db.bak']);

    expect((await migrate([], third)).changed).toBe(false);
    expect(await getBundles()).toEqual(expected);
    await expect(migrate([], first)).rejects.toThrow('newer version');
  });

  test('Knows which paths are in the project', () => {
    expect(getProjectPath(dir, path.join(dir, 'a', 'b.png'))).toBe(path.join('a', 'b.png'));
    expect(getProjectPath(dir, path.join(dir, '..hidden'))).toBe('..hidden');
    expect(getProjectPath(dir, dir)).toBeUndefined();
    expect(getProjectPath(dir, `${dir}2${path.sep}a.png`)).toBeUndefined();
    expect(getProjectPath(dir, path.dirname(dir))).toBeUndefined();
  });
});
