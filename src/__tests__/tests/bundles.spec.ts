/* eslint-disable no-bitwise */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { buffer } from 'stream/consumers';
import { gzipSync } from 'zlib';
import { test, expect, _electron as electron, Page, ElectronApplication } from '@playwright/test';
import JSZip from 'jszip';
import tar from 'tar-stream';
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
        // Where Unity keeps its downloads, so the tests don't see real ones
        ASSETSTORE_CACHE_PATH: path.join(tempDir, 'unity'),
        NODE_ENV: 'development',
        START_MINIMIZED: 'true',
      },
    });
    page = await electronApp.firstWindow();
    // Instead of a dialog that waits for someone to close it, which would hang the tests
    await electronApp.evaluate(() => {
      const errors: string[] = [];
      (globalThis as { uncaughtErrors?: string[] }).uncaughtErrors = errors;
      process.on('uncaughtException', (error) => errors.push(error.stack ?? `${error}`));
    });
    // Direct Electron console to Node terminal.
    page.on('console', console.log);
  });

  test.afterEach(async () => {
    const errors = await electronApp
      .evaluate(() => (globalThis as { uncaughtErrors?: string[] }).uncaughtErrors?.splice(0))
      // The last test quits the app
      .catch(() => []);
    expect(errors ?? []).toEqual([]);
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
        const [{ query, variables }] = await request.json();
        // The fields are undocumented, so the import has to go on without those that are gone
        if (query.includes('popularTags')) {
          return Response.json([{ errors: [{ message: 'Cannot query field "popularTags"' }] }]);
        }
        const results = Array.from({ length: 150 }, (_, i) => ({
          id: `purchase-${i}`,
          grantTime: '2024-01-02T03:04:05Z',
          tagging: i === 0 ? ['#internal', 'favorite'] : [],
          product: {
            id: `${1000 + i}`,
            name: `Unity Asset ${i}`,
            mainImage: { icon: '//cdn.example/icon.png' },
            publisher: { name: 'Publisher' },
            category: { longName: '3D/Props/Low Poly' },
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
          tags: ['favorite', '3d', 'props', 'low poly'],
        },
      });
      // The bundle added by hand is linked to the purchase, and keeps its own name
      expect(bundles.find((b) => b.id === manual.id)).toMatchObject({
        name: manual.name,
        bundle: { sourceId: 'purchase-1', tags: ['3d', 'props', 'low poly'] },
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

  const chooseInDialogs = (folder: string, button = 0) =>
    electronApp.evaluate(
      ({ dialog }, [filePath, response]) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath as string] });
        dialog.showMessageBox = async () => ({
          response: response as number,
          checkboxChecked: false,
        });
      },
      [folder, button],
    );

  const crc32 = (bytes: Buffer) => {
    let crc = 0xffffffff;
    bytes.forEach((byte) => {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    });
    return (crc ^ 0xffffffff) >>> 0;
  };

  /** Makes a RAR 5 archive without compression, as nothing free can write them */
  const createRar = (files: Record<string, string>) => {
    const vint = (value: number): number[] =>
      value < 128 ? [value] : [(value % 128) + 128, ...vint(Math.floor(value / 128))];
    const uint32 = (value: number) => {
      const bytes = Buffer.alloc(4);
      bytes.writeUInt32LE(value);
      return [...bytes];
    };
    const block = (header: number[], data = Buffer.alloc(0)) => {
      const sized = Buffer.from([...vint(header.length), ...header]);
      return Buffer.concat([Buffer.from(uint32(crc32(sized))), sized, data]);
    };
    return Buffer.concat([
      Buffer.from('526172211a070100', 'hex'),
      block([1, 0, 0]),
      ...Object.entries(files).map(([name, contents]) => {
        const data = Buffer.from(contents);
        const nameBytes = Buffer.from(name);
        const size = vint(data.length);
        const checksum = uint32(crc32(data));
        return block(
          // Type, flags, sizes, attributes, checksum, not compressed, made on Unix, name
          [
            2,
            2,
            ...size,
            4,
            ...size,
            0,
            ...checksum,
            0,
            1,
            ...vint(nameBytes.length),
            ...nameBytes,
          ],
          data,
        );
      }),
      block([5, 0, 0]),
    ]);
  };

  test('Check Itch Import', async () => {
    const rar = createRar({
      'Sounds/Ünï – drone.wav': 'drone',
      // Electron reads these as archives of its own
      'Data/game.asar': 'asar',
      '../../../escaped-1.txt': 'escaped',
      '..\\..\\..\\escaped-2.txt': 'escaped',
      // Unity's, which go
      'Sounds/Ünï – drone.wav.meta': 'fileFormatVersion: 2\nguid: 1',
      'Data.meta': 'fileFormatVersion: 2\nguid: 2',
      // Not Unity's, or about nothing in the pack, which stay
      'Data/game.asar.meta': 'my notes',
      'notes.meta': 'fileFormatVersion: 2\nguid: 3',
    });
    const rars = [rar, rar.subarray(0, 60)].map((b) => b.toString('base64'));
    const zip = await new JSZip().file('model.txt', 'model').generateAsync({ type: 'base64' });
    await electronApp.evaluate(
      (electronModule, [zipData, ...rarData]) => {
        const original = globalThis.fetch;
        const game = (id: number, title: string, classification: string) => ({
          created_at: '2024-02-10T18:25:12Z',
          game: {
            id,
            title,
            classification,
            url: `https://author.itch.io/item-${id}`,
            short_text: 'Short text',
            user: { username: 'author', display_name: 'Author' },
          },
        });
        const upload = (id: number, filename: string) => ({ id, filename, storage: 'hosted' });
        const respond = (url: URL): unknown => {
          const pageNumber = url.searchParams.get('page');
          switch (url.pathname) {
            case '/profile':
              return { user: { id: 1 } };
            case '/profile/collections':
              return { collections: [{ id: 7, title: 'My Assets', games_count: 3 }, { id: 8 }] };
            case '/collections/7/collection-games':
              if (pageNumber === '1') {
                return {
                  collection_games: [game(1, 'Pack: Vol. 1', 'assets'), game(2, 'A Game', 'game')],
                };
              }
              // Itch.io sends empty lists as objects
              return {
                collection_games: pageNumber === '2' ? [game(3, 'Paid Pack', 'assets')] : {},
              };
            case '/profile/owned-keys':
              if (url.searchParams.get('game_ids')) {
                const isOwned = url.searchParams.get('game_ids') === '1';
                return { owned_keys: isOwned ? [{ id: 11, game_id: 1 }] : {} };
              }
              return { owned_keys: pageNumber === '1' ? [game(4, 'Owned Pack', 'assets')] : {} };
            case '/games/1/uploads':
              return {
                uploads:
                  url.searchParams.get('download_key_id') === '11'
                    ? [upload(20, 'a.rar'), upload(21, 'a.zip'), upload(22, 'b.zip')]
                    : {},
              };
            case '/games/4/uploads':
              return { uploads: [upload(30, 'Sounds.rar'), upload(31, 'Broken.RAR')] };
            case '/games/3/uploads':
              return { uploads: {} };
            default:
              return undefined;
          }
        };
        (globalThis as { restoreFetch?: () => void }).restoreFetch = () => {
          globalThis.fetch = original;
        };
        globalThis.fetch = async (input, init) => {
          const url = new URL(`${input}`);
          if (url.hostname !== 'api.itch.io') return original(input, init);
          if (new Headers(init?.headers).get('Authorization') !== 'Bearer test-key') {
            return Response.json({ errors: ['invalid key'] }, { status: 403 });
          }
          if (url.pathname === '/uploads/22/download') {
            return new Response(Buffer.from(zipData, 'base64'));
          }
          const rarIndex = ['/uploads/30/download', '/uploads/31/download'].indexOf(url.pathname);
          if (rarIndex >= 0) return new Response(Buffer.from(rarData[rarIndex], 'base64'));
          const body = respond(url);
          return body ? Response.json(body) : Response.json({ errors: ['not found'] });
        };
      },
      [zip, ...rars],
    );

    const importItch = (options?: ImportOptions) =>
      ipcMainApiInvokeHandler(electronApp, 'importBundles', 'itch', options);
    const getNames = async () => (await getImported('itch')).map((b) => b.name).sort();

    try {
      expect(await ipcMainApiInvokeHandler(electronApp, 'checkLogin', 'itch')).toBe(false);
      await expect(importItch()).rejects.toThrow('Not signed in to itch.io');
      await expect(
        ipcMainApiInvokeHandler(electronApp, 'login', 'itch', 'wrong-key'),
      ).rejects.toThrow("didn't accept the API key");
      expect(await ipcMainApiInvokeHandler(electronApp, 'checkLogin', 'itch')).toBe(false);

      await ipcMainApiInvokeHandler(electronApp, 'login', 'itch', ' test-key ');
      expect(await ipcMainApiInvokeHandler(electronApp, 'checkLogin', 'itch')).toBe(true);
      expect(readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).not.toContain('test-key');

      expect(await ipcMainApiInvokeHandler(electronApp, 'getImportCollections', 'itch')).toEqual([
        { id: '7', name: 'My Assets', count: 3 },
        { id: '8', name: 'Collection 8', count: undefined },
      ]);

      // Only the chosen collection, and twice as it must not duplicate anything
      await importItch({ collections: ['7'] });
      await importItch({ collections: ['7'] });
      expect(await getNames()).toEqual(['Pack: Vol. 1', 'Paid Pack']);
      await importItch({ collections: ['7', 'owned'], includeGames: true });
      expect(await getNames()).toEqual(['A Game', 'Owned Pack', 'Pack: Vol. 1', 'Paid Pack']);

      const bundles = await getImported('itch');
      const pack = bundles.find((b) => b.name === 'Pack: Vol. 1')!;
      expect(pack.bundle).toMatchObject({
        sourceId: '1',
        sourceUrl: 'https://author.itch.io/item-1',
        description: 'Short text\n\nBy Author',
      });

      const target = path.join(projectDir, 'itch');
      mkdirSync(target);
      await chooseInDialogs(target, 2);
      const paid = bundles.find((b) => b.name === 'Paid Pack')!;
      await expect(
        ipcMainApiInvokeHandler(electronApp, 'downloadBundle', paid.id, true),
      ).rejects.toThrow('bought or claimed');

      expect(await ipcMainApiInvokeHandler(electronApp, 'downloadBundle', pack.id, true)).toBe(
        path.join('itch', 'Pack_ Vol. 1'),
      );
      const folder = path.join(target, 'Pack_ Vol. 1');
      expect(readFileSync(path.join(folder, 'model.txt'), 'utf8')).toBe('model');
      expect(JSON.parse(readFileSync(path.join(folder, 'bundle.json'), 'utf8'))).toMatchObject({
        sourceId: '1',
        sourceType: 'itch',
      });
      expect((await getImported('itch')).find((b) => b.id === pack.id)).toBeUndefined();

      // Rar files are always extracted, and leave nothing behind when they are broken
      const owned = bundles.find((b) => b.name === 'Owned Pack')!;
      const ownedFolder = path.join(target, 'Owned Pack');
      await chooseInDialogs(target, 1);
      await expect(
        ipcMainApiInvokeHandler(electronApp, 'downloadBundle', owned.id, false),
      ).rejects.toThrow('Could not extract the archive');
      expect(existsSync(ownedFolder)).toBe(false);
      await chooseInDialogs(target, 0);
      await ipcMainApiInvokeHandler(electronApp, 'downloadBundle', owned.id, false);
      expect(readFileSync(path.join(ownedFolder, 'Sounds', 'Ünï – drone.wav'), 'utf8')).toBe(
        'drone',
      );
      expect(readFileSync(path.join(ownedFolder, 'Data', 'game.asar'), 'utf8')).toBe('asar');
      const metaFiles = (readdirSync(ownedFolder, { recursive: true }) as string[])
        .filter((f) => f.endsWith('.meta'))
        .sort();
      expect(metaFiles).toEqual([path.join('Data', 'game.asar.meta'), 'notes.meta']);
      const everything = readdirSync(tempDir, { recursive: true }) as string[];
      const escaped = everything.filter((f) => f.includes('escaped'));
      const inside = path.relative(tempDir, ownedFolder) + path.sep;
      expect(escaped).toHaveLength(2);
      expect(escaped.every((f) => f.startsWith(inside))).toBe(true);
      expect(
        readdirSync(path.join(projectDir, '.cache')).filter((f) => f.startsWith('download-')),
      ).toEqual([]);

      await ipcMainApiInvokeHandler(electronApp, 'logout', 'itch');
      expect(await ipcMainApiInvokeHandler(electronApp, 'checkLogin', 'itch')).toBe(false);
    } finally {
      await electronApp.evaluate(() =>
        (globalThis as { restoreFetch?: () => void }).restoreFetch?.(),
      );
      await deleteImported('itch');
      rmSync(path.join(projectDir, 'itch'), { recursive: true, force: true });
    }
  });

  test('Check Link Virtual Bundle To Folder', async () => {
    const root = path.join(projectDir, 'linked');
    const createVirtual = async (id: string) => {
      const bundle: VirtualBundle = {
        id,
        name: 'Linked',
        date: new Date(),
        description: 'From the store',
        tags: ['store', 'shared'],
        sourceUrl: 'https://example.com/pack',
      };
      await ipcMainApiInvokeHandler(electronApp, 'createVirtualBundle', bundle);
    };
    const link = async (id: string, folder: string) => {
      await chooseInDialogs(folder);
      return ipcMainApiInvokeHandler(electronApp, 'linkBundleToFolder', id);
    };
    const readBundle = (folder: string) =>
      JSON.parse(readFileSync(path.join(folder, 'bundle.json'), 'utf8'));

    const plain = path.join(root, 'plain');
    const existing = path.join(root, 'existing');
    mkdirSync(path.join(existing, 'inside'), { recursive: true });
    mkdirSync(plain);
    writeFileSync(path.join(plain, 'asset.txt'), 'asset');
    writeFileSync(
      path.join(existing, 'bundle.json'),
      JSON.stringify({ description: 'My own', tags: ['mine', 'shared'], custom: 1 }),
    );

    try {
      await createVirtual('link-1');
      await expect(link('link-1', tempDir)).rejects.toThrow('inside the project');
      await expect(link('link-1', projectDir)).rejects.toThrow('inside the project');
      await expect(link('link-1', path.join(existing, 'inside'))).rejects.toThrow(
        'already part of the bundle existing',
      );
      expect(existsSync(path.join(existing, 'inside', 'bundle.json'))).toBe(false);

      expect(await link('link-1', plain)).toBe(path.join('linked', 'plain'));
      expect(readBundle(plain)).toMatchObject({
        description: 'From the store',
        tags: ['store', 'shared'],
        sourceUrl: 'https://example.com/pack',
      });
      expect(readBundle(plain)).not.toHaveProperty('$loki');
      expect(readFileSync(path.join(plain, 'asset.txt'), 'utf8')).toBe('asset');

      // What the user entered for the folder stays
      await createVirtual('link-2');
      await link('link-2', existing);
      expect(readBundle(existing)).toMatchObject({
        description: 'My own',
        tags: ['mine', 'shared', 'store'],
        custom: 1,
        sourceUrl: 'https://example.com/pack',
      });

      const ids = ((await ipcMainApiInvokeHandler(electronApp, 'getBundles')) as BundleInfo[]).map(
        (b) => b.id,
      );
      expect(ids).toEqual(expect.arrayContaining([path.join('linked', 'plain')]));
      expect(ids).not.toContain('link-1');
      expect(ids).not.toContain('link-2');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  /** Makes a package like those Unity downloads, which describe themselves in the gzip header */
  const createUnityPackage = async (files: Record<string, string>, header?: object) => {
    const pack = tar.pack();
    Object.entries(files).forEach(([pathname, contents], i) => {
      const id = `${i}`.padStart(32, '0');
      pack.entry({ name: id, type: 'directory' });
      // Folders have no asset
      if (contents) pack.entry({ name: `${id}/asset` }, contents);
      pack.entry({ name: `${id}/asset.meta` }, 'guid');
      pack.entry({ name: `${id}/pathname` }, `${pathname}\n00`);
    });
    pack.finalize();
    const zipped = gzipSync(await buffer(pack));
    if (!header) return zipped;

    const json = Buffer.from(JSON.stringify(header));
    const extra = Buffer.alloc(6);
    extra.writeUInt16LE(json.length + 4, 0);
    extra.write('A$', 2, 'latin1');
    extra.writeUInt16LE(json.length, 4);
    zipped[3] = 4;
    return Buffer.concat([zipped.subarray(0, 10), extra, json, zipped.subarray(10)]);
  };

  test('Check Unpack Unity Packages', async () => {
    const downloads = path.join(tempDir, 'unity', 'Asset Store-5.x', 'Publisher', 'Category');
    const target = path.join(projectDir, 'unity');
    const readBundle = (folder: string) =>
      JSON.parse(readFileSync(path.join(folder, 'bundle.json'), 'utf8'));
    const getPackages = async () =>
      (await ipcMainApiInvokeHandler(electronApp, 'getUnityPackages')) as UnityPackageInfo[];
    const unpack = (files: string[]) =>
      ipcMainApiInvokeHandler(electronApp, 'unpackUnityPackages', files);

    // Unity hasn't downloaded anything yet
    expect(await getPackages()).toEqual([]);
    // Unity's copies are kept, to unpack them again
    await ipcMainApiInvokeHandler(electronApp, 'setSetting', 'unityRemoveDownloads', false);

    mkdirSync(downloads, { recursive: true });
    mkdirSync(target);
    const storePackage = path.join(downloads, 'Store Pack.unitypackage');
    const ownPackage = path.join(downloads, 'Own.unitypackage');
    const brokenPackage = path.join(downloads, 'Broken.unitypackage');
    writeFileSync(
      storePackage,
      await createUnityPackage(
        {
          'Assets/Pack': '',
          'Assets/Pack/Models/Rock.fbx': 'rock',
          'Assets/Pack/Readme.txt': 'readme',
          'Packages/com.pack/a.png': 'png',
        },
        {
          id: '4242',
          title: 'Store Pack: Rocks',
          version: '1.2',
          category: { label: '3D Models/Props' },
          publisher: { label: 'Publisher' },
        },
      ),
    );
    writeFileSync(
      ownPackage,
      await createUnityPackage({
        '../../../escaped.txt': 'escaped',
        'C:\\absolute.txt': 'absolute',
        'Assets/a.txt': 'a',
      }),
    );
    const whole = await createUnityPackage({ 'Assets/big.txt': 'x'.repeat(5000) });
    writeFileSync(brokenPackage, whole.subarray(0, whole.length - 20));

    const virtual: VirtualBundle = {
      id: 'unity-virtual',
      name: 'Bought Rocks',
      date: new Date(),
      tags: ['favorite'],
      sourceUrl: 'https://assetstore.unity.com/packages/slug/4242',
      sourceType: 'unity' as VirtualBundle['sourceType'],
      sourceId: 'purchase',
    };

    try {
      expect(await getPackages()).toMatchObject([
        { name: 'Broken', inLibrary: false },
        { name: 'Own', inLibrary: false },
        { name: 'Store Pack: Rocks', productId: '4242', publisher: 'Publisher', inLibrary: false },
      ]);

      await chooseInDialogs(tempDir);
      await expect(unpack([ownPackage])).rejects.toThrow('inside the project');

      // Without a virtual bundle, what the package says is used
      await chooseInDialogs(target);
      expect(await unpack([storePackage])).toEqual([path.join('unity', 'Store Pack_ Rocks')]);
      const folder = path.join(target, 'Store Pack_ Rocks');
      expect(readFileSync(path.join(folder, 'Pack', 'Models', 'Rock.fbx'), 'utf8')).toBe('rock');
      expect(readFileSync(path.join(folder, 'Pack', 'Readme.txt'), 'utf8')).toBe('readme');
      expect(existsSync(path.join(folder, 'Packages', 'com.pack', 'a.png'))).toBe(true);
      expect(readBundle(folder)).toMatchObject({
        description: 'By Publisher',
        tags: ['3d models', 'props'],
        sourceType: 'unity',
        sourceUrl: 'https://assetstore.unity.com/packages/slug/4242',
      });
      expect((await getPackages()).find((p) => p.productId)?.inLibrary).toBe(true);
      await expect(unpack([storePackage])).rejects.toThrow('already exists');

      // With one, it is replaced by the folder and keeps what the user entered
      await ipcMainApiInvokeHandler(electronApp, 'createVirtualBundle', virtual);
      await ipcMainApiInvokeHandler(electronApp, 'unpackUnityBundle', virtual.id);
      expect(readBundle(path.join(target, 'Bought Rocks'))).toMatchObject({
        tags: ['favorite'],
        sourceId: 'purchase',
      });
      expect((await getImported('unity')).some((b) => b.id === virtual.id)).toBe(false);

      // A broken package leaves nothing behind, and the others are still unpacked
      await expect(unpack([brokenPackage, ownPackage])).rejects.toThrow('Could not unpack Broken');
      expect(existsSync(path.join(target, 'Broken'))).toBe(false);
      expect(
        readdirSync(path.join(projectDir, '.cache')).filter((f) => f.startsWith('unpack-')),
      ).toEqual([]);
      // Names can't lead out of the folder
      const own = path.join(target, 'Own');
      expect(readdirSync(own).sort()).toEqual(['C_', 'a.txt', 'bundle.json', 'escaped.txt']);
      expect(readBundle(own).sourceType).toBeUndefined();
      // Unity's files stay as they were
      expect(readdirSync(downloads)).toHaveLength(3);
    } finally {
      await ipcMainApiInvokeHandler(electronApp, 'deleteBundle', virtual.id).catch(() => {});
      rmSync(target, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  test('Check Download With Unity', async () => {
    const downloads = path.join(tempDir, 'unity', 'Asset Store-5.x');
    const packagePath = path.join(downloads, 'Waiting Publisher', 'Tools', 'Pack.unitypackage');
    const target = path.join(projectDir, 'unity-download');
    const virtual: VirtualBundle = {
      id: 'unity-download',
      name: 'Waited Pack',
      date: new Date(),
      tags: ['mine'],
      sourceUrl: 'https://assetstore.unity.com/packages/tools/waited-pack-5151',
      sourceType: 'unity' as VirtualBundle['sourceType'],
    };
    const download = () => ipcMainApiInvokeHandler(electronApp, 'downloadWithUnity', virtual.id);
    /** Unity, as far as the app can tell */
    const fakeUnity = (registered: boolean) =>
      electronApp.evaluate(({ app, shell }, isRegistered) => {
        const fs = (
          process as unknown as { getBuiltinModule(id: string): typeof import('fs') }
        ).getBuiltinModule('fs');
        const state = { links: [] as string[], trashed: [] as string[] };
        (globalThis as { fakeUnity?: typeof state }).fakeUnity = state;
        app.getApplicationNameForProtocol = () => (isRegistered ? 'Unity' : '');
        shell.openExternal = async (url) => {
          state.links.push(url);
        };
        // Instead of the real Recycle Bin
        shell.trashItem = async (file) => {
          state.trashed.push(file);
          fs.rmSync(file);
        };
      }, registered);
    const getFakeUnity = () =>
      electronApp.evaluate(
        () => (globalThis as { fakeUnity?: { links: string[]; trashed: string[] } }).fakeUnity!,
      );
    const pack = await createUnityPackage(
      { 'Assets/Tool/tool.txt': 'tool' },
      { id: '5151', title: 'Waited Pack', publisher: { label: 'Waiting Publisher' } },
    );

    mkdirSync(target);
    await ipcMainApiInvokeHandler(electronApp, 'setSetting', 'unityRemoveDownloads', true);
    try {
      await ipcMainApiInvokeHandler(electronApp, 'createVirtualBundle', virtual);
      await ipcMainApiInvokeHandler(electronApp, 'createVirtualBundle', {
        ...virtual,
        id: 'unity-no-page',
        sourceUrl: 'https://example.com',
      });
      await chooseInDialogs(target);

      await fakeUnity(false);
      await expect(
        ipcMainApiInvokeHandler(electronApp, 'downloadWithUnity', 'unity-no-page'),
      ).rejects.toThrow('has no Asset Store page');
      await expect(download()).rejects.toThrow("Unity isn't set up");
      expect((await getFakeUnity()).links).toEqual([]);

      await fakeUnity(true);
      const done = download();
      await expect
        .poll(async () => (await getFakeUnity()).links)
        .toEqual(['com.unity3d.kharma:content/5151']);
      // Unity writes it bit by bit, which mustn't be unpacked yet
      mkdirSync(path.dirname(packagePath), { recursive: true });
      writeFileSync(packagePath, pack.subarray(0, 40));
      await new Promise((resolve) => {
        setTimeout(resolve, 2500);
      });
      writeFileSync(packagePath, pack);

      expect(await done).toBe(path.join('unity-download', 'Waited Pack'));
      const folder = path.join(target, 'Waited Pack');
      expect(readFileSync(path.join(folder, 'Tool', 'tool.txt'), 'utf8')).toBe('tool');
      expect(JSON.parse(readFileSync(path.join(folder, 'bundle.json'), 'utf8'))).toMatchObject({
        tags: ['mine'],
        description: 'By Waiting Publisher',
      });
      expect((await getImported('unity')).some((b) => b.id === virtual.id)).toBe(false);
      // Unity's copy went to the Recycle Bin, with the folders it leaves empty
      expect((await getFakeUnity()).trashed).toEqual([packagePath]);
      expect(readdirSync(downloads).filter((f) => f === 'Waiting Publisher')).toEqual([]);

      // Packages that aren't Unity's stay
      const elsewhere = path.join(tempDir, 'Elsewhere.unitypackage');
      writeFileSync(elsewhere, await createUnityPackage({ 'Assets/e.txt': 'e' }));
      await ipcMainApiInvokeHandler(electronApp, 'unpackUnityPackages', [elsewhere]);
      expect(existsSync(elsewhere)).toBe(true);
      expect((await getFakeUnity()).trashed).toHaveLength(1);
    } finally {
      await ipcMainApiInvokeHandler(electronApp, 'deleteBundle', 'unity-no-page').catch(() => {});
      await ipcMainApiInvokeHandler(electronApp, 'deleteBundle', virtual.id).catch(() => {});
      rmSync(target, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  test('Check Humble Login Closes Its Window', async () => {
    const countWindows = () =>
      electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    await electronApp.evaluate(({ session }) => {
      session
        .fromPartition('persist:humble')
        .protocol.handle(
          'https',
          () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }),
        );
    });
    try {
      const before = await countWindows();
      expect(await ipcMainApiInvokeHandler(electronApp, 'checkLogin', 'humble')).toBe(false);
      await ipcMainApiInvokeHandler(electronApp, 'importBundles', 'humble');
      expect(await countWindows()).toBe(before);
    } finally {
      await electronApp.evaluate(({ session }) => {
        session.fromPartition('persist:humble').protocol.unhandle('https');
      });
    }
  });

  // Has to be the last one, as it quits the app
  test('Check Closing The Main Window Quits', async () => {
    const exited = new Promise((resolve) => {
      electronApp.process().once('exit', resolve);
    });
    await electronApp.evaluate(({ BrowserWindow }) => {
      const [main] = BrowserWindow.getAllWindows();
      // A hidden window that was left open
      const hidden = new BrowserWindow({ show: false });
      hidden.setTitle('hidden');
      setTimeout(() => main.close(), 100);
    });
    await exited;
  });
});
