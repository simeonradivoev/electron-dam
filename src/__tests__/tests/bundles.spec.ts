import { cpSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { test, expect, _electron as electron, Page, ElectronApplication } from '@playwright/test';
import ipcMainApiInvokeHandler from './utils';

const mainPath = path.join(
  __dirname,
  '..',
  '..',
  '..',
  'release',
  'app',
  'dist',
  'main',
  'main.js',
);

/**
 * For Getting started with Playwright, see here:
 * @see https://playwright.dev/docs/intro
 */

test.describe.serial(() => {
  let page: Page;
  let electronApp: ElectronApplication;
  const tempDir = mkdtempSync(path.join(tmpdir(), 'electron-dam-test-'));
  const userDataDir = path.join(tempDir, 'user');
  // The app saves to the project, so never open the tracked one
  const projectDir = path.join(tempDir, 'project');
  test.beforeAll('Setup', async () => {
    const assets = path.join(__dirname, '..', 'assets');
    cpSync(assets, projectDir, {
      recursive: true,
      filter: (source) => path.basename(source) !== '.cache',
    });
    electronApp = await electron.launch({
      // Keep store sessions of the real app out of the tests
      args: [mainPath, `--user-data-dir=${userDataDir}`],
      env: {
        DAM_PROJECT_DIR: projectDir,
        NODE_ENV: 'development',
        START_MINIMIZED: 'true',
      },
    });
    page = await electronApp.firstWindow();
    // Direct Electron console to Node terminal.
    page.on('console', console.log);
  });

  test.afterAll(async () => {
    await electronApp.close();
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  test('Loaded Project Dir', async () => {
    expect(await ipcMainApiInvokeHandler(electronApp, 'getProjectDirectory')).toBe(projectDir);
  });

  test('Check Bundles Load', async () => {
    expect(await ipcMainApiInvokeHandler(electronApp, 'getBundles')).toHaveLength(2);
  });

  test('Check Create/Delete Virtual Bundle', async () => {
    const bundle: VirtualBundle = {
      id: '42069',
      name: 'Test',
      date: new Date(),
    };
    await ipcMainApiInvokeHandler(electronApp, 'createVirtualBundle', bundle);
    expect(
      ((await ipcMainApiInvokeHandler(electronApp, 'getBundles')) as VirtualBundle[]).filter(
        (b) => b.id == bundle.id,
      ),
    ).toHaveLength(1);
    await ipcMainApiInvokeHandler(electronApp, 'deleteBundle', bundle.id);
    expect(
      ((await ipcMainApiInvokeHandler(electronApp, 'getBundles')) as VirtualBundle[]).filter(
        (b) => b.id == bundle.id,
      ),
    ).toHaveLength(0);
  });

  const getImported = async (provider: string) =>
    ((await ipcMainApiInvokeHandler(electronApp, 'getBundles')) as BundleInfo[]).filter(
      (b) => b.bundle.sourceType === provider,
    );

  const deleteImported = async (provider: string) => {
    const bundles = await getImported(provider);
    await Promise.all(
      bundles.map((b) => ipcMainApiInvokeHandler(electronApp, 'deleteBundle', b.id)),
    );
  };

  test('Check Store Login Required', async () => {
    await electronApp.evaluate(({ session }) => {
      session
        .fromPartition('persist:fab')
        .protocol.handle('https', () => new Response('<html></html>', { status: 403 }));
    });
    try {
      expect(await ipcMainApiInvokeHandler(electronApp, 'checkLogin', 'fab')).toBe(false);
      expect(await ipcMainApiInvokeHandler(electronApp, 'checkLogin', 'unity')).toBe(false);
      await expect(ipcMainApiInvokeHandler(electronApp, 'importBundles', 'fab')).rejects.toThrow(
        'Not signed in to Fab',
      );
      await expect(ipcMainApiInvokeHandler(electronApp, 'importBundles', 'unity')).rejects.toThrow(
        'Not signed in to Unity Asset Store',
      );
    } finally {
      await electronApp.evaluate(({ session }) => {
        session.fromPartition('persist:fab').protocol.unhandle('https');
      });
    }
  });

  test('Check Fab Import', async () => {
    await electronApp.evaluate(async ({ session }) => {
      const fab = session.fromPartition('persist:fab');
      await fab.cookies.set({ url: 'https://www.fab.com', name: 'fab_sessionid', value: 'test' });
      fab.protocol.handle('https', (request) => {
        const url = new URL(request.url);
        if (url.pathname === '/i/users/me') return Response.json({ uid: 'me' });
        if (url.pathname === '/library') {
          return new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
        }
        if (url.pathname !== '/i/library/search') return new Response(null, { status: 404 });

        const entry = (id: string) => ({
          uid: `library-${id}`,
          createdAt: '2025-11-07T14:33:38.314358+00:00',
          listing: {
            uid: `listing-${id}`,
            title: `Fab Asset ${id}`,
            productType: '3d-model',
            publisher: { sellerName: 'Seller' },
            thumbnails: [
              {
                images: [
                  { url: 'https://media.fab.com/large.jpg', width: 1920 },
                  { url: 'https://media.fab.com/medium.jpg', width: 640 },
                  { url: 'https://media.fab.com/small.jpg', width: 320 },
                ],
              },
            ],
          },
        });
        return Response.json(
          url.searchParams.get('cursor') === 'page2'
            ? { results: [entry('b'), { uid: 'delisted' }], cursors: { next: null } }
            : { results: [entry('a')], cursors: { next: 'page2' } },
        );
      });
    });

    try {
      expect(await ipcMainApiInvokeHandler(electronApp, 'checkLogin', 'fab')).toBe(true);
      // Resolves and closes its window once the store recognizes the session
      await ipcMainApiInvokeHandler(electronApp, 'login', 'fab');
      await ipcMainApiInvokeHandler(electronApp, 'importBundles', 'fab');
      // Importing again must not duplicate anything
      await ipcMainApiInvokeHandler(electronApp, 'importBundles', 'fab');

      const bundles = await getImported('fab');
      expect(bundles.map((b) => b.name).sort()).toEqual(['Fab Asset a', 'Fab Asset b']);
      const first = bundles.find((b) => b.name === 'Fab Asset a')!;
      expect(first.isVirtual).toBe(true);
      expect(first.previewUrl).toBe('https://media.fab.com/medium.jpg');
      expect(first.bundle).toMatchObject({
        sourceId: 'library-a',
        sourceUrl: 'https://www.fab.com/listings/listing-a',
        tags: ['3d-model'],
        description: 'By Seller',
      });

      await ipcMainApiInvokeHandler(electronApp, 'logout', 'fab');
      expect(
        await electronApp.evaluate(({ session }) =>
          session.fromPartition('persist:fab').cookies.get({ name: 'fab_sessionid' }),
        ),
      ).toHaveLength(0);
    } finally {
      await deleteImported('fab');
      await electronApp.evaluate(({ session }) => {
        session.fromPartition('persist:fab').protocol.unhandle('https');
      });
    }
  });

  test('Check Unity Import', async () => {
    const manual: VirtualBundle = {
      id: 'manual-unity',
      name: 'My Own Name',
      date: new Date(),
      sourceUrl: 'https://assetstore.unity.com/packages/tools/some-asset-1001?aid=1',
    };
    await ipcMainApiInvokeHandler(electronApp, 'createVirtualBundle', manual);
    await electronApp.evaluate(async ({ session }) => {
      const unity = session.fromPartition('persist:unity');
      await unity.cookies.set({
        url: 'https://assetstore.unity.com',
        name: '_csrf',
        value: 'token%3D',
      });
      unity.protocol.handle('https', async (request) => {
        if (request.headers.get('x-csrf-token') !== 'token=') {
          return new Response(null, { status: 403 });
        }
        const [{ variables }] = await request.json();
        const results = Array.from({ length: 150 }, (_, i) => ({
          id: `purchase-${i}`,
          grantTime: '2024-01-02T03:04:05Z',
          tagging: i === 0 ? ['#internal', 'favorite'] : [],
          product: {
            id: `${1000 + i}`,
            name: `Unity Asset ${i}`,
            mainImage: { icon: '//cdn.example/icon.png' },
            publisher: { name: 'Publisher' },
          },
        }));
        const start = variables.page * variables.pageSize;
        return Response.json([
          {
            data: {
              searchMyAssets: {
                results: results.slice(start, start + variables.pageSize),
                total: results.length,
              },
            },
          },
        ]);
      });
    });

    try {
      expect(await ipcMainApiInvokeHandler(electronApp, 'checkLogin', 'unity')).toBe(true);
      await ipcMainApiInvokeHandler(electronApp, 'importBundles', 'unity');

      const bundles = await getImported('unity');
      expect(bundles).toHaveLength(150);
      expect(bundles.find((b) => b.name === 'Unity Asset 0')).toMatchObject({
        previewUrl: 'https://cdn.example/icon.png',
        bundle: {
          sourceUrl: 'https://assetstore.unity.com/packages/slug/1000',
          tags: ['favorite'],
        },
      });
      // The bundle added by hand is linked to the purchase, and keeps its own name
      expect(bundles.find((b) => b.id === manual.id)).toMatchObject({
        name: manual.name,
        bundle: { sourceId: 'purchase-1' },
      });

      await expect(
        ipcMainApiInvokeHandler(electronApp, 'downloadBundle', manual.id, false),
      ).rejects.toThrow("can't be downloaded");
    } finally {
      await deleteImported('unity');
      await electronApp.evaluate(({ session }) => {
        session.fromPartition('persist:unity').protocol.unhandle('https');
      });
    }
  });
});
