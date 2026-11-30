import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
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

  test('Is built again when files without metadata were added or removed', async () => {
    await app.close();
    markSaved();
    writeFileSync(path.join(projectDir, 'iron_barrel.png'), '');
    rmSync(path.join(projectDir, 'wooden_crate.png'));
    await openProject();
    expect(wasSaved()).toBe(true);
    expect(await find('barrel')).toContain('iron_barrel.png');
    expect(await find('crate')).not.toContain('wooden_crate.png');
  });

  test('Is built again when metadata changed', async () => {
    await app.close();
    markSaved();
    writeFileSync(
      path.join(projectDir, 'iron_barrel.png.dam'),
      JSON.stringify({ tags: ['dungeon'] }),
    );
    await openProject();
    expect(wasSaved()).toBe(true);
    expect(await find('dungeon')).toContain('iron_barrel.png');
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
