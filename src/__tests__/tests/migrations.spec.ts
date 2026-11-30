import { createHash } from 'crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { test, expect, _electron as electron, ElectronApplication } from '@playwright/test';
import ipcMainApiInvokeHandler from './utils';

const mainPath = path.join(__dirname, '../../../release/app/dist/main/main.js');

let tempDir: string;
let projectDir: string;
let userDataDir: string;
let electronApp: ElectronApplication | undefined;

test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'electron-dam-migrations-'));
  projectDir = path.join(tempDir, 'project');
  userDataDir = path.join(tempDir, 'user');
  mkdirSync(projectDir);
  mkdirSync(userDataDir);
});

const closeApp = async () => {
  await electronApp?.close();
  electronApp = undefined;
};

test.afterEach(async () => {
  await closeApp();
  rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const launchApp = async () => {
  electronApp = await electron.launch({
    args: [mainPath, `--user-data-dir=${userDataDir}`],
    env: { DAM_PROJECT_DIR: projectDir, NODE_ENV: 'development', START_MINIMIZED: 'true' },
  });
  await electronApp.firstWindow();
};

const invoke = (message: Parameters<typeof ipcMainApiInvokeHandler>[1], ...args: unknown[]) =>
  ipcMainApiInvokeHandler(electronApp!, message, ...args);

const write = (file: string, contents: string | object) => {
  const absolute = path.join(projectDir, file);
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, typeof contents === 'string' ? contents : JSON.stringify(contents));
};

const read = (file: string) => readFileSync(path.join(projectDir, file), 'utf8');
const readJson = (file: string) => JSON.parse(read(file));

const collection = (name: string, uniqueNames: string[], data: object[]) => ({
  name,
  uniqueNames,
  data: data.map((entry, i) => ({
    ...entry,
    meta: { revision: 0, created: 1665929933262, version: 0 },
    $loki: i + 1,
  })),
  idIndex: data.map((_, i) => i + 1),
  binaryIndices: {},
  constraints: null,
  transforms: {},
  objType: name,
  dirty: false,
  maxId: data.length,
  DynamicViews: [],
  events: {},
  changes: [],
});

/** A database as 1.x saves it, after it was already wrongly marked as migrated */
const writeDatabase = (files: object[], bundles: object[], extra: object[] = []) =>
  write('dam-database.db', {
    filename: 'dam-database.db',
    collections: [
      collection('files', ['path'], files),
      collection('bundles', ['id'], bundles),
      ...extra,
    ],
    databaseVersion: 1.5,
    name: '1.1.1',
  });

const getCollection = (name: string): any[] =>
  readJson('dam-database.db').collections.find((c: any) => c.name === name)?.data;

/** Everything in the project but caches and the database, by path */
const getFiles = () =>
  Object.fromEntries(
    readdirSync(projectDir, { recursive: true, encoding: 'utf8' })
      .filter((file) => !file.startsWith('.') && !file.startsWith('dam-database'))
      .filter((file) => statSync(path.join(projectDir, file)).isFile())
      .sort()
      .map((file) => [file.replaceAll('\\', '/'), read(file)]),
  );

const getBackups = () => {
  const folder = path.join(projectDir, '.dam-backup');
  return existsSync(folder)
    ? readdirSync(folder, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.bak'))
        .map((file) => file.replaceAll('\\', '/').split('/').slice(1).join('/'))
        .sort()
    : [];
};

const absolute = (file: string) => path.join(projectDir, file);

test('Migrates tags of projects before 1.0.0', async () => {
  const description = 'A shiny coin';
  const described = {
    description,
    embeddings: {
      model: 'Xenova/gte-small',
      data: Array(384).fill(0.05),
      hash: createHash('md5').update(description).digest('hex'),
    },
    fromTheFuture: { keep: true },
  };
  ['new', 'described', 'edited', 'cleared', 'damaged', 'other'].forEach((name) =>
    write(`Pack/${name}.obj`, ''),
  );
  write('Pack/bundle.json', { sourceUrl: 'https://example.com' });
  write('Pack/described.obj.dam', described);
  write('Pack/edited.obj.dam', { tags: ['mine'] });
  write('Pack/cleared.obj.dam', { tags: [] });
  write('Pack/damaged.obj.dam', '{"tags": ["keep m');
  write('Pack/other.obj.dam', '{ "peaks": "abc",  "custom": 1 }');
  write('Plain/a.obj', '');
  // An empty archive
  write('Archive.zip', `PK\x05\x06${'\0'.repeat(18)}`);
  // Shares the start of its path with the project
  mkdirSync(`${projectDir}2`);
  writeFileSync(path.join(`${projectDir}2`, 'a.obj'), '');

  const kept = [
    { path: path.join(`${projectDir}2`, 'a.obj'), tags: ['outside'] },
    { path: 'Z:\\Assets\\moved.obj', tags: ['moved'] },
    { path: absolute('Pack/damaged.obj'), tags: ['damaged'] },
    { path: absolute('Plain'), tags: ['folder'] },
    { tags: ['no path'] },
  ];
  writeDatabase(
    [
      { path: absolute('Pack/new.obj'), tags: ['a', 'b'] },
      { path: absolute('Pack/described.obj'), tags: ['coin'] },
      { path: absolute('Pack/edited.obj'), tags: ['old'] },
      { path: absolute('Pack/cleared.obj'), tags: ['old'] },
      { path: absolute('Pack'), tags: ['pack'] },
      { path: absolute('Archive.zip'), tags: ['zip'] },
      { path: 'virtual-1', tags: ['virtual'] },
      { path: 'virtual-2', tags: ['old'] },
      ...kept,
    ],
    [
      { id: 'virtual-1', name: 'One', date: '2025-12-05T22:02:11.470Z' },
      { id: 'virtual-2', name: 'Two', date: '2025-12-05T22:02:11.470Z', tags: ['mine'] },
    ],
  );
  const before = getFiles();
  const databaseBefore = read('dam-database.db');

  await launchApp();
  const bundles = (await invoke('getBundles')) as BundleInfo[];
  expect(bundles.map((b) => b.id).sort()).toEqual([
    'Archive.zip',
    'Pack',
    'virtual-1',
    'virtual-2',
  ]);
  expect(bundles.find((b) => b.id === 'virtual-1')!.bundle.tags).toEqual(['virtual']);
  expect(bundles.find((b) => b.id === 'virtual-2')!.bundle.tags).toEqual(['mine']);
  expect(await invoke('getTags', 'Pack/new.obj')).toEqual(['a', 'b']);

  const after = getFiles();
  const { 'Pack/described.obj.dam': afterDescribed, ...rest } = after;
  expect(JSON.parse(afterDescribed)).toEqual({ ...described, tags: ['coin'] });
  const { 'Pack/described.obj.dam': beforeDescribed, ...unchanged } = before;
  expect(rest).toEqual({
    ...unchanged,
    'Pack/new.obj.dam': '{"tags":["a","b"]}',
    'Pack/bundle.json': '{"sourceUrl":"https://example.com","tags":["pack"]}',
    'Archive.zip.bundle.json': '{"tags":["zip"]}',
  });

  expect(
    getCollection('files').map(({ path: p, tags }) => (p ? { path: p, tags } : { tags })),
  ).toEqual(kept);
  expect(getCollection('migrations').map((m) => m.name)).toEqual(['01-migration.ts']);
  expect(getBackups()).toEqual([
    'Pack/bundle.json.bak',
    'Pack/cleared.obj.dam.bak',
    'Pack/damaged.obj.dam.bak',
    'Pack/described.obj.dam.bak',
    'Pack/edited.obj.dam.bak',
    'dam-database.db.bak',
  ]);
  const [backup] = readdirSync(absolute('.dam-backup'));
  expect(read(`.dam-backup/${backup}/dam-database.db.bak`)).toBe(databaseBefore);
  expect(read(`.dam-backup/${backup}/Pack/described.obj.dam.bak`)).toBe(beforeDescribed);

  // Backups aren't part of the library
  const root = (await invoke('getFileChildrenPaths', '')) as string[];
  expect(root.some((p) => p.includes('.dam-backup'))).toBe(false);

  // Opening it again changes nothing
  await closeApp();
  await launchApp();
  expect(await invoke('getTags', 'Pack/new.obj')).toEqual(['a', 'b']);
  expect(getFiles()).toEqual(after);
  expect(readdirSync(absolute('.dam-backup'))).toEqual([backup]);
});

test('Finishes a migration that was interrupted', async () => {
  // The first file was written before a crash, but the database wasn't saved
  write('a.obj', '');
  write('a.obj.dam', { tags: ['a'] });
  write('b.obj', '');
  writeDatabase(
    [
      { path: absolute('a.obj'), tags: ['a'] },
      { path: absolute('b.obj'), tags: ['b'] },
    ],
    [],
  );
  await launchApp();
  expect(await invoke('getTags', 'a.obj')).toEqual(['a']);
  expect(await invoke('getTags', 'b.obj')).toEqual(['b']);
  expect(getCollection('files')).toEqual([]);
});

test('Opens a new project without a backup', async () => {
  await launchApp();
  expect(await invoke('getBundles')).toEqual([]);
  expect(getCollection('migrations').map((m) => m.name)).toEqual(['01-migration.ts']);
  expect(getBackups()).toEqual([]);

  // Still saves by itself
  await invoke('createVirtualBundle', { id: 'new', name: 'New', date: new Date() });
  await expect
    .poll(() => getCollection('bundles')?.map((b) => b.id), { timeout: 15000 })
    .toEqual(['new']);
});

test('Does not open a project of a newer version', async () => {
  writeDatabase(
    [],
    [{ id: 'a', name: 'A', date: '2025-12-05T22:02:11.470Z' }],
    [collection('migrations', ['name'], [{ name: '99-future.ts', appliedAt: '2030-01-01' }])],
  );
  const before = read('dam-database.db');
  // Has to be replaced before it's used, as a real dialog would have to be closed by hand
  electronApp = await electron.launch({
    args: [
      '-r',
      path.join(__dirname, '..', 'stub-dialog.js'),
      mainPath,
      `--user-data-dir=${userDataDir}`,
    ],
    env: { DAM_PROJECT_DIR: projectDir, NODE_ENV: 'development', START_MINIMIZED: 'true' },
  });
  await electronApp.firstWindow();
  const messages = await electronApp.evaluate(() => (globalThis as any).shownMessages);
  expect(messages).toHaveLength(1);
  expect(messages[0].detail).toContain('newer version');
  await expect(invoke('getBundles')).rejects.toThrow();
  await closeApp();
  expect(read('dam-database.db')).toBe(before);
});

test('Never overwrites damaged or newer metadata', async () => {
  const damaged = '{"tags": ["keep m';
  const newer = '{"formatVersion":99,"tags":["keep"],"description":"keep"}';
  write('damaged.obj', '');
  write('damaged.obj.dam', damaged);
  write('newer.obj', '');
  write('newer.obj.dam', newer);
  write('fine.obj', '');
  write('fine.obj.dam', '{"tags":["a"],"custom":1}');
  write('empty.obj', '');
  write('empty.obj.dam', '');
  write('Bundle/bundle.json', '{"description":');
  await launchApp();

  await expect(invoke('setTags', 'damaged.obj', ['x'])).rejects.toThrow('damaged');
  await expect(invoke('setTags', 'newer.obj', ['x'])).rejects.toThrow('newer version');
  await expect(invoke('updateBundle', 'Bundle', { description: 'x' })).rejects.toThrow('damaged');
  await invoke('createBundle', 'Bundle');
  expect(await invoke('getTags', 'newer.obj')).toEqual(['keep']);

  // One file that can't be changed doesn't stop the others
  await invoke('setTags', 'empty.obj', ['b']);
  await invoke('addTags', 'fine.obj', ['b']);
  expect(readJson('fine.obj.dam')).toEqual({ tags: ['a', 'b'], custom: 1 });
  await invoke('removeAllTags', '');

  expect(getFiles()).toMatchObject({
    'damaged.obj.dam': damaged,
    'newer.obj.dam': newer,
    'fine.obj.dam': '{"tags":[],"custom":1}',
    'empty.obj.dam': '{"tags":[]}',
    'Bundle/bundle.json': '{"description":',
  });
});

test('Opening a project does not rewrite its metadata', async () => {
  write('Pack/bundle.json', '{ "tags": ["a"] }');
  write('Pack/a.obj', '');
  write('Pack/a.obj.dam', '{ "tags": ["b"], "custom": 1 }');
  write('Zip.zip', `PK\x05\x06${'\0'.repeat(18)}`);
  write('Zip.zip.bundle.json', '{ "tags": ["c"] }');
  const before = getFiles();
  await launchApp();
  const bundles = (await invoke('getBundles')) as BundleInfo[];
  expect(bundles.map((b) => [b.id, b.bundle.tags]).sort()).toEqual([
    ['Pack', ['a']],
    ['Zip.zip', ['c']],
  ]);
  expect(await invoke('getTags', 'Pack/a.obj')).toEqual(['b']);
  await closeApp();
  expect(getFiles()).toEqual(before);
});

test('Changing metadata keeps the asset in the search index', async () => {
  write('Pack/bundle.json', '{}');
  write('Pack/coin.obj', '');
  write('Pack/coin.obj.dam', '{"tags":["first"]}');
  await launchApp();
  const find = async (query: string) => JSON.stringify(await invoke('search', query, [], 0));
  await expect.poll(() => find('coin'), { timeout: 15000 }).toContain('first');
  await invoke('setTags', 'Pack/coin.obj', ['second']);
  await expect.poll(() => find('coin'), { timeout: 15000 }).toContain('second');
});

test('Reads settings of 1.0.0', async () => {
  const file = path.join(userDataDir, 'config.json');
  writeFileSync(
    file,
    JSON.stringify({
      projectDirectory: 'D:\\Assets',
      windowSize: { width: 1200, height: 800 },
      ollamaModel: 'llava',
    }),
  );
  await launchApp();
  expect(await invoke('getSetting', 'ollamaModel')).toBe('llava');
  await closeApp();
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
    projectDirectory: 'D:\\Assets',
    ollamaModel: 'llava',
  });
});
