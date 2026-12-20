import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { gunzipSync, gzipSync } from 'zlib';
import { test, expect, _electron as electron, ElectronApplication } from '@playwright/test';
import { searchIndexTask } from '../../shared/constants';
import ipcMainApiInvokeHandler from './utils';

const mainPath = path.join(__dirname, '../../../release/app/dist/main/main.js');
const oldDate = new Date('2020-01-01');

test.describe.serial('Saved search index', () => {
  let app: ElectronApplication;
  const tempDir = mkdtempSync(path.join(tmpdir(), 'electron-dam-index-'));
  const projectDir = path.join(tempDir, 'project');
  const cacheDir = path.join(projectDir, '.cache');

  const indexPath = () => {
    const indexes = readdirSync(cacheDir).filter((name) => name.startsWith('searchIndex'));
    expect(indexes).toHaveLength(1);
    return path.join(cacheDir, indexes[0]);
  };

  /** Makes it visible if the index is written again */
  const markSaved = () => utimesSync(indexPath(), oldDate, oldDate);
  const wasSaved = () => statSync(indexPath()).mtimeMs !== oldDate.getTime();

  interface SavedIndex {
    index: { docs: { docs: Record<string, { id: string; filename: string }> } };
  }

  const readSaved = (): SavedIndex => JSON.parse(gunzipSync(readFileSync(indexPath())).toString());
  const getSavedEntry = (saved: SavedIndex, id: string) =>
    Object.values(saved.index.docs.docs).find((d) => d.id === id);

  /** Changes a saved entry without changing its file, which is undone if the entry is built again */
  const markEntry = (id: string) => {
    const saved = readSaved();
    getSavedEntry(saved, id)!.filename = 'marked';
    writeFileSync(indexPath(), gzipSync(JSON.stringify(saved)));
  };
  const isEntryMarked = (id: string) => getSavedEntry(readSaved(), id)?.filename === 'marked';

  const isIndexing = async () =>
    ((await ipcMainApiInvokeHandler(app, 'getTasks')) as TaskMetadata[]).some(
      (t) => t.label === searchIndexTask,
    );

  const openProject = async () => {
    app = await electron.launch({
      args: [mainPath, `--user-data-dir=${path.join(tempDir, 'user')}`],
      env: { DAM_PROJECT_DIR: projectDir, NODE_ENV: 'development', START_MINIMIZED: 'true' },
    });
    await app.firstWindow();
    await expect.poll(isIndexing, { timeout: 20000 }).toBe(false);
  };

  const find = async (query: string) => {
    const results = (await ipcMainApiInvokeHandler(app, 'search', query, [], 0)) as {
      nodes: { path: string }[];
    };
    return results.nodes.map((n) => n.path);
  };

  test.beforeAll(async () => {
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(path.join(projectDir, 'grüne_burg.png'), '');
    writeFileSync(path.join(projectDir, 'wooden_crate.png'), '');
    await openProject();
  });

  test.afterAll(async () => {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  test('Is saved once built', async () => {
    indexPath();
    expect(await find('crate')).toContain('wooden_crate.png');
  });

  test('Is loaded when nothing changed', async () => {
    await app.close();
    markSaved();
    await openProject();
    expect(wasSaved()).toBe(false);
    expect(await find('crate')).toContain('wooden_crate.png');
    expect(await find('burg')).toContain('grüne_burg.png');
  });

  test('Is built again when asked to', async () => {
    markSaved();
    await ipcMainApiInvokeHandler(app, 'reIndexFiles');
    expect(wasSaved()).toBe(true);
    expect(await find('crate')).toContain('wooden_crate.png');
  });

  test('Is updated when files without metadata were added or removed', async () => {
    await app.close();
    markEntry('grüne_burg.png');
    markSaved();
    writeFileSync(path.join(projectDir, 'iron_barrel.png'), '');
    rmSync(path.join(projectDir, 'wooden_crate.png'));
    await openProject();
    expect(wasSaved()).toBe(true);
    expect(await find('barrel')).toContain('iron_barrel.png');
    expect(await find('crate')).not.toContain('wooden_crate.png');
    expect(isEntryMarked('grüne_burg.png')).toBe(true);
  });

  test('Is updated when metadata changed', async () => {
    await app.close();
    markSaved();
    writeFileSync(
      path.join(projectDir, 'iron_barrel.png.dam'),
      JSON.stringify({ tags: ['dungeon'] }),
    );
    await openProject();
    expect(wasSaved()).toBe(true);
    expect(await find('dungeon')).toContain('iron_barrel.png');
    expect(isEntryMarked('iron_barrel.png')).toBe(false);
    expect(isEntryMarked('grüne_burg.png')).toBe(true);
  });

  test('Only updates what was changed while the project was open', async () => {
    await ipcMainApiInvokeHandler(app, 'addTags', 'iron_barrel.png', ['rusty']);
    await app.close();
    markSaved();
    await openProject();
    expect(wasSaved()).toBe(true);
    expect(await find('rusty')).toContain('iron_barrel.png');
    expect(isEntryMarked('grüne_burg.png')).toBe(true);
    // Nothing is left to update
    await app.close();
    markSaved();
    await openProject();
    expect(wasSaved()).toBe(false);
  });

  test('Updates the assets of a bundle when it changed', async () => {
    await app.close();
    const bundleDir = path.join(projectDir, 'pack');
    const asset = path.join('pack', 'old_lamp.png');
    mkdirSync(bundleDir);
    writeFileSync(path.join(projectDir, asset), '');
    writeFileSync(path.join(bundleDir, 'bundle.json'), JSON.stringify({ tags: ['victorian'] }));
    await openProject();
    expect(await find('victorian')).toEqual(expect.arrayContaining(['pack', asset]));

    await app.close();
    writeFileSync(path.join(bundleDir, 'bundle.json'), JSON.stringify({ tags: ['steampunk'] }));
    await openProject();
    expect(await find('steampunk')).toEqual(expect.arrayContaining(['pack', asset]));
    expect(await find('victorian')).not.toContain(asset);
    expect(isEntryMarked('grüne_burg.png')).toBe(true);
  });

  test('Is built again when damaged', async () => {
    await app.close();
    writeFileSync(indexPath(), 'damaged');
    markSaved();
    await openProject();
    expect(wasSaved()).toBe(true);
    expect(await find('barrel')).toContain('iron_barrel.png');
  });
});
