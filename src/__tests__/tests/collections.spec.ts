import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { test, expect, _electron as electron, ElectronApplication } from '@playwright/test';
import ipcMainApiInvokeHandler from './utils';

const mainPath = path.join(__dirname, '../../../release/app/dist/main/main.js');

test.describe.serial('Collections', () => {
  let app: ElectronApplication;
  const tempDir = mkdtempSync(path.join(tmpdir(), 'electron-dam-collections-'));
  const projectDir = path.join(tempDir, 'project');
  const sounds = path.join('Sounds', 'Doors');
  const door = path.join(sounds, 'door_open.wav');
  const creak = path.join(sounds, 'door_creak.wav');
  const step = path.join('Sounds', 'step.wav');

  const launch = async () => {
    app = await electron.launch({
      args: [mainPath, `--user-data-dir=${path.join(tempDir, 'user')}`],
      env: { DAM_PROJECT_DIR: projectDir, NODE_ENV: 'development', START_MINIMIZED: 'true' },
    });
    await app.firstWindow();
  };
  const invoke = <T>(channel: Parameters<typeof ipcMainApiInvokeHandler>[1], ...args: unknown[]) =>
    ipcMainApiInvokeHandler(app, channel, ...args) as Promise<T>;
  const getCollection = (id: string) => invoke<AssetCollection | null>('getCollection', id);
  const paths = (collection: AssetCollection | null) => collection?.items.map((i) => i.path);

  test.beforeAll(async () => {
    mkdirSync(path.join(projectDir, sounds), { recursive: true });
    [door, creak, step].forEach((file) => writeFileSync(path.join(projectDir, file), 'RIFF'));
    writeFileSync(path.join(tempDir, 'outside.wav'), 'RIFF');
    await launch();
  });

  test.afterAll(async () => {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  let doorsId: string;

  test('Creates collections with files', async () => {
    expect(await invoke('getCollections')).toEqual([]);
    // Paths from the renderer use forward slashes
    const created = await invoke<AssetCollectionSummary>('createCollection', ' Doors ', [
      door.replaceAll('\\', '/'),
      door,
      sounds,
    ]);
    doorsId = created.id;
    // Trimmed, duplicates and folders skipped
    expect(created).toMatchObject({ name: 'Doors', itemCount: 1 });
    const collection = await getCollection(doorsId);
    expect(collection?.items).toEqual([
      expect.objectContaining({ path: door, fileType: 'Audio', missing: false }),
    ]);
    // Can also be looked up by name
    expect((await getCollection('doors'))?.id).toBe(doorsId);
  });

  test('Adds and removes files', async () => {
    expect(await invoke('addToCollection', doorsId, [creak, door, step])).toBe(2);
    expect(paths(await getCollection(doorsId))).toEqual([door, creak, step]);
    expect(await invoke('removeFromCollection', doorsId, [step, 'not/there.wav'])).toBe(1);
    expect(paths(await getCollection(doorsId))).toEqual([door, creak]);
  });

  test('Rejects files outside the project', async () => {
    await expect(
      invoke('addToCollection', doorsId, [path.join(tempDir, 'outside.wav')]),
    ).rejects.toThrow(/not a file in the project/);
    await expect(invoke('addToCollection', doorsId, ['../outside.wav'])).rejects.toThrow(
      /not a file in the project/,
    );
    expect(paths(await getCollection(doorsId))).toEqual([door, creak]);
  });

  test('Renames, with unique names', async () => {
    const other = await invoke<AssetCollectionSummary>('createCollection', 'Steps', [step]);
    await expect(invoke('updateCollection', other.id, { name: 'DOORS' })).rejects.toThrow(
      /already/,
    );
    await expect(invoke('createCollection', '  ')).rejects.toThrow(/needs a name/);
    expect(
      await invoke('updateCollection', doorsId, {
        name: 'Door Sounds',
        description: 'For level 1',
      }),
    ).toMatchObject({ name: 'Door Sounds', description: 'For level 1', itemCount: 2 });
    const names = (await invoke<AssetCollectionSummary[]>('getCollections')).map((c) => c.name);
    expect(names).toEqual(['Door Sounds', 'Steps']);
  });

  test('Marks files that are gone', async () => {
    renameSync(path.join(projectDir, creak), path.join(projectDir, sounds, 'moved.wav'));
    const items = (await getCollection(doorsId))?.items;
    expect(items?.map((i) => i.missing)).toEqual([false, true]);
  });

  test('Deletes collections', async () => {
    const steps = (await invoke<AssetCollectionSummary[]>('getCollections')).find(
      (c) => c.name === 'Steps',
    )!;
    await invoke('deleteCollection', steps.id);
    expect(await getCollection(steps.id)).toBeNull();
    await expect(invoke('deleteCollection', steps.id)).rejects.toThrow(/no collection/);
    // The files are kept
    expect(readFileSync(path.join(projectDir, step), 'utf8')).toBe('RIFF');
  });

  test('Are kept when the project is opened again', async () => {
    // Saved by the database's autosave
    await expect
      .poll(() => readFileSync(path.join(projectDir, 'dam-database.db'), 'utf8'), {
        timeout: 15000,
      })
      .toContain('For level 1');
    await app.close();
    await launch();
    const collection = await getCollection(doorsId);
    expect(collection).toMatchObject({ name: 'Door Sounds', description: 'For level 1' });
    expect(paths(collection)).toEqual([door, creak]);
  });
});
