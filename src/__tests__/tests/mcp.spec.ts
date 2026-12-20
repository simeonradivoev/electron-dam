import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { createServer } from 'net';
import { tmpdir } from 'os';
import path from 'path';
import { test, expect, _electron as electron, ElectronApplication } from '@playwright/test';
import sharp from 'sharp';
import ipcMainApiInvokeHandler from './utils';

const mainPath = path.join(__dirname, '../../../release/app/dist/main/main.js');
const SAMPLE_RATE = 44100;

/** Mono 16 bit WAV */
function createWav(seconds: number, sample: (time: number) => number) {
  const length = Math.round(seconds * SAMPLE_RATE);
  const wav = Buffer.alloc(44 + length * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + length * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(SAMPLE_RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(length * 2, 40);
  for (let i = 0; i < length; i += 1) {
    wav.writeInt16LE(Math.round(sample(i / SAMPLE_RATE) * 32767), 44 + i * 2);
  }
  return wav;
}

const tone = (time: number, frequency: number) => Math.sin(2 * Math.PI * frequency * time);

/** Sound index with a vector per path, in the format sound-index.ts reads */
function createSoundIndex(sounds: { key: string; path: string; vector: number[] }[]) {
  const header = Buffer.from(
    JSON.stringify({
      version: 1,
      model: 'Xenova/larger_clap_general',
      entries: sounds.map(({ key, path: file }) => ({ key, path: file, size: 1, mtimeMs: 1 })),
    }),
  );
  const length = Buffer.alloc(4);
  length.writeUInt32LE(header.length);
  const vectors = new Float32Array(sounds.length * 512);
  sounds.forEach(({ vector }, i) => vectors.set(vector, i * 512));
  return Buffer.concat([length, header, Buffer.from(vectors.buffer)]);
}

function getFreePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

test.describe.serial('MCP server', () => {
  let electronApp: ElectronApplication;
  let status: McpStatus;
  const tempDir = mkdtempSync(path.join(tmpdir(), 'electron-dam-mcp-'));
  const projectDir = path.join(tempDir, 'project');
  const bundleDir = path.join(projectDir, 'Test Sounds');

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(status.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${status.token}`,
        ...headers,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  const request = async (method: string, params?: object) =>
    (await (await post({ jsonrpc: '2.0', id: 1, method, params })).json()) as any;

  const callTool = async (name: string, args: object = {}) =>
    (await request('tools/call', { name, arguments: args })).result;

  const callJsonTool = async (name: string, args: object = {}) => {
    const result = await callTool(name, args);
    expect(result.isError, result.content[0].text).toBeFalsy();
    return JSON.parse(result.content[0].text);
  };

  test.beforeAll('Setup', async () => {
    ['Wav', 'Mp3', 'Doors'].forEach((d) => mkdirSync(path.join(bundleDir, d), { recursive: true }));
    writeFileSync(
      path.join(bundleDir, 'bundle.json'),
      JSON.stringify({ description: 'Sounds for tests' }),
    );
    // Starts after 0.5 seconds, is low and fades out quickly
    const hit = createWav(1, (t) => (t < 0.5 ? 0 : 0.8 * tone(t, 200) * Math.exp(-(t - 0.5) * 40)));
    writeFileSync(path.join(bundleDir, 'Wav', 'gun_rifleShot_03.wav'), hit);
    writeFileSync(path.join(bundleDir, 'Mp3', 'gun_rifleShot_03.wav'), hit);
    writeFileSync(
      path.join(bundleDir, 'Doors', 'gun_rifleShot_03.wav'),
      createWav(2, (t) => 0.1 * tone(t, 6000)),
    );
    await sharp({ create: { width: 2000, height: 1000, channels: 3, background: 'red' } })
      .png()
      .toFile(path.join(bundleDir, 'brick_wall.png'));
    writeFileSync(path.join(tempDir, 'secret.wav'), hit);
    mkdirSync(path.join(projectDir, '.cache'));
    writeFileSync(
      path.join(projectDir, '.cache', 'soundIndex.bin'),
      createSoundIndex([
        {
          key: 'Audio/test/sounds/gun_rifleshot_03',
          path: path.join('Test Sounds', 'Wav', 'gun_rifleShot_03.wav'),
          vector: [1, 0],
        },
        {
          key: 'Audio/test/sounds/doors/gun_rifleshot_03',
          path: path.join('Test Sounds', 'Doors', 'gun_rifleShot_03.wav'),
          vector: [0.6, 0.8],
        },
      ]),
    );

    electronApp = await electron.launch({
      args: [mainPath, `--user-data-dir=${path.join(tempDir, 'user')}`],
      env: { DAM_PROJECT_DIR: projectDir, NODE_ENV: 'development', START_MINIMIZED: 'true' },
    });
    await electronApp.firstWindow();
  });

  test.afterAll(async () => {
    await electronApp.close();
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  const getStatus = async () =>
    (await ipcMainApiInvokeHandler(electronApp, 'getMcpStatus')) as McpStatus;

  test('Is off until enabled', async () => {
    expect(await getStatus()).toMatchObject({ running: false });
    await ipcMainApiInvokeHandler(electronApp, 'setSetting', 'mcpPort', await getFreePort());
    await ipcMainApiInvokeHandler(electronApp, 'setSetting', 'mcpEnabled', true);
    status = await getStatus();
    expect(status).toMatchObject({ running: true });
    expect(status.token).toHaveLength(48);
  });

  test('Rejects requests it should not answer', async () => {
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
    expect((await post(ping)).status).toBe(200);
    expect((await post(ping, { Authorization: '' })).status).toBe(401);
    expect((await post(ping, { Authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await post(ping, { Origin: 'https://example.com' })).status).toBe(403);
    expect((await post(ping, { Origin: 'null' })).status).toBe(403);
    expect((await post(ping, { 'MCP-Protocol-Version': '1999-01-01' })).status).toBe(400);
    expect((await post('not json')).status).toBe(400);
    expect((await post([ping])).status).toBe(400);
    expect((await post('x'.repeat(2 * 1024 * 1024)).catch(() => ({ status: 413 }))).status).toBe(
      413,
    );
    const get = await fetch(status.url, { headers: { Authorization: `Bearer ${status.token}` } });
    expect(get.status).toBe(405);
  });

  test('Speaks the protocol', async () => {
    const { result } = await request('initialize', { protocolVersion: '2025-06-18' });
    expect(result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
    expect(
      (await request('initialize', { protocolVersion: '2099-01-01' })).result.protocolVersion,
    ).toBe('2025-11-25');
    expect((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    expect((await request('nope')).error.code).toBe(-32601);
    const { tools } = (await request('tools/list')).result;
    expect(tools.map((t: any) => t.name)).toEqual([
      'library_overview',
      'search_assets',
      'list_folder',
      'find_similar_sounds',
      'get_asset',
      'preview_asset',
      'list_collections',
      'get_collection',
      'create_collection',
      'update_collection',
      'add_to_collection',
      'remove_from_collection',
      'delete_collection',
    ]);
    tools.forEach((t: any) => expect(t.inputSchema.type).toBe('object'));
    const changing = tools.filter((t: any) => !t.annotations.readOnlyHint).map((t: any) => t.name);
    expect(changing).toEqual([
      'create_collection',
      'update_collection',
      'add_to_collection',
      'remove_from_collection',
      'delete_collection',
    ]);
  });

  test('Describes the library', async () => {
    await expect
      .poll(async () => (await callJsonTool('library_overview')).counts, { timeout: 15000 })
      .toEqual({ Audio: 3, Textures: 1, Bundle: 1 });
    expect((await callJsonTool('library_overview')).bundles).toEqual([
      { id: 'Test Sounds', assets: 4 },
    ]);
  });

  test('Finds parts of names and merges formats', async () => {
    const { results } = await callJsonTool('search_assets', {
      query: 'rifle shot',
      types: ['Audio'],
      details: true,
    });
    expect(results).toHaveLength(2);
    expect(results.filter((r: any) => r.sameAssetInOtherFormats?.length === 1)).toHaveLength(1);

    const long = await callJsonTool('search_assets', { query: 'rifle', minDurationSec: 1.5 });
    expect(long.results.map((r: any) => r.id)).toEqual([
      path.join('Test Sounds', 'Doors', 'gun_rifleShot_03.wav'),
    ]);
    // Short unless asked for details
    expect(Object.keys(long.results[0]).sort()).toEqual(['durationSec', 'id', 'match']);
    const invalid = await callTool('search_assets', { query: 'rifle', types: ['Nope'] });
    expect(invalid.isError).toBe(true);
  });

  test('Limits matches', async () => {
    const find = async (args: object) =>
      (await callJsonTool('search_assets', { types: ['Audio'], ...args })).results;
    // Plurals and starts of words match too
    expect(await find({ query: 'rifles gun', minMatch: 1 })).toHaveLength(2);
    const half = await find({ query: 'rifle violin', minMatch: 0.5 });
    expect(half.map((r: any) => r.match)).toEqual([0.5, 0.5]);
    expect(await find({ query: 'rifle violin', minMatch: 0.6 })).toEqual([]);
    expect(await find({ query: 'rifle', maxMatches: 1 })).toHaveLength(1);

    const id = 'Test Sounds/Wav/gun_rifleShot_03.wav';
    const similar = (args: object) => callJsonTool('find_similar_sounds', { id, ...args });
    expect(await similar({ minSoundSimilarity: 0.5 })).toHaveLength(1);
    expect(await similar({ minSoundSimilarity: 0.7 })).toEqual([]);
    const results = await Promise.all(
      [{ minMatch: 1.1 }, { minSoundSimilarity: -1 }, { maxMatches: 0 }].map((args) =>
        callTool('search_assets', { query: 'rifle', ...args }),
      ),
    );
    results.forEach((result) => expect(result.isError).toBe(true));
  });

  test('Lists folders', async () => {
    const list = (args: object = {}) => callJsonTool('list_folder', args);
    const [doors, mp3, wav] = ['Doors', 'Mp3', 'Wav'].map((d) => `${d}/gun_rifleShot_03.wav`);

    expect(await list()).toEqual({
      folder: '',
      folderCount: 1,
      assetCount: 0,
      folders: { 'Test Sounds': 4 },
      assets: [],
    });
    const bundle = {
      folder: 'Test Sounds',
      folderCount: 3,
      assetCount: 1,
      folders: { Doors: 1, Mp3: 1, Wav: 1 },
      assets: ['brick_wall.png'],
    };
    expect(await list({ folder: 'Test Sounds' })).toEqual(bundle);
    expect(await list({ folder: './Test Sounds/' })).toEqual(bundle);
    expect(await list({ folder: bundleDir })).toEqual(bundle);
    const inner = await list({ folder: 'Test Sounds/Wav' });
    expect(inner).toMatchObject({ folder: 'Test Sounds/Wav', assets: ['gun_rifleShot_03.wav'] });
    // Folder and name make an id
    await callJsonTool('get_asset', { ids: [`${inner.folder}/${inner.assets[0]}`] });

    // Copies in other formats aren't merged
    expect(await list({ folder: 'Test Sounds', recursive: true })).toEqual({
      folder: 'Test Sounds',
      assetCount: 4,
      assets: ['brick_wall.png', doors, mp3, wav],
    });
    expect(await list({ recursive: true, types: ['Audio'] })).toMatchObject({
      assets: [doors, mp3, wav].map((name) => `Test Sounds/${name}`),
    });
    expect(await list({ folder: 'Test Sounds', types: ['Textures'] })).toMatchObject({
      folderCount: 0,
      assets: ['brick_wall.png'],
    });

    // Pages cover folders and then assets
    const first = await list({ folder: 'Test Sounds', limit: 2 });
    expect(first).toMatchObject({ nextOffset: 2, folders: { Doors: 1, Mp3: 1 }, assets: [] });
    const second = await list({ folder: 'Test Sounds', limit: 2, offset: first.nextOffset });
    expect(second).toMatchObject({ folders: { Wav: 1 }, assets: ['brick_wall.png'] });
    expect(second.nextOffset).toBeUndefined();

    // Neither parts of names nor anything outside of the project
    const missing = ['Test', 'Nope', '..', '../', tempDir, 'Test Sounds/../..', '.cache'];
    const results = await Promise.all(missing.map((folder) => callTool('list_folder', { folder })));
    results.forEach((result) => expect(result.isError).toBe(true));
  });

  test('Measures audio', async () => {
    const [hit, hum] = await callJsonTool('get_asset', {
      ids: [
        // Forward slashes should work everywhere
        'Test Sounds/Wav/gun_rifleShot_03.wav',
        path.join('Test Sounds', 'Doors', 'gun_rifleShot_03.wav'),
      ],
    });
    expect(hit.absolutePath).toBe(path.join(bundleDir, 'Wav', 'gun_rifleShot_03.wav'));
    expect(hit.bundle).toMatchObject({ name: 'Test Sounds', license: 'unknown' });
    expect(hit.measured).toMatchObject({ durationSec: 1, channels: 1, events: 1 });
    expect(hit.measured.leadingSilenceSec).toBeCloseTo(0.5, 1);
    expect(hit.measured.decayMs).toBeLessThan(120);
    expect(hit.measured.brightnessHz).toBeLessThan(500);
    expect(hit.measured.loop.seamlessLikely).toBe(false);
    expect(hum.measured.peakDb).toBeCloseTo(-20, 0);
    expect(hum.measured.brightnessHz).toBeGreaterThan(5900);
    expect(hum.measured.brightnessHz).toBeLessThan(6100);
    expect(hum.measured.loop.seamlessLikely).toBe(true);
  });

  test('Finds similar sounds', async () => {
    // Copies in other formats share an embedding
    const similar = await callJsonTool('find_similar_sounds', {
      id: 'Test Sounds/Mp3/gun_rifleShot_03.wav',
    });
    expect(similar).toEqual([
      {
        id: path.join('Test Sounds', 'Doors', 'gun_rifleShot_03.wav'),
        soundSimilarity: 0.6,
        durationSec: 2,
      },
    ]);
    const count = async (args: object) =>
      (
        await callJsonTool('find_similar_sounds', {
          id: 'Test Sounds/Mp3/gun_rifleShot_03.wav',
          ...args,
        })
      ).length;
    expect(await count({ bundle: 'doors' })).toBe(1);
    expect(await count({ bundle: 'music' })).toBe(0);
    expect(await count({ minDurationSec: 1, maxDurationSec: 3 })).toBe(1);
    expect(await count({ minDurationSec: 30 })).toBe(0);
    expect(await count({ minSoundSimilarity: 0.7 })).toBe(0);
    expect(
      (await callTool('find_similar_sounds', { id: 'Test Sounds/brick_wall.png' })).isError,
    ).toBe(true);
  });

  test('Lists processed sounds', async () => {
    const list = (options: object) =>
      ipcMainApiInvokeHandler(electronApp, 'getIndexedSounds', { limit: 10, ...options });
    const doors = path.join('Test Sounds', 'Doors', 'gun_rifleShot_03.wav');
    const wav = path.join('Test Sounds', 'Wav', 'gun_rifleShot_03.wav');
    // The last one first, and without labels as there's no model to make them
    expect(await list({})).toMatchObject({ total: 2, sounds: [{ path: doors }, { path: wav }] });
    expect(await list({ limit: 1 })).toMatchObject({ total: 2, sounds: [{ path: doors }] });
    expect(await list({ filter: 'RIFLE wav' })).toMatchObject({ total: 2 });
    expect(await list({ filter: 'rifle doors' })).toMatchObject({
      total: 1,
      sounds: [{ path: doors, labels: undefined }],
    });
    expect(await list({ failedOnly: true })).toEqual({ total: 0, sounds: [] });
    // Other formats are the same sound
    const get = (file: string) => ipcMainApiInvokeHandler(electronApp, 'getIndexedSound', file);
    expect(await get('Test Sounds/Mp3/gun_rifleShot_03.wav')).toMatchObject({ path: wav });
    expect(await get('Test Sounds/brick_wall.png')).toBeNull();
    const getSimilar = (file: string) =>
      ipcMainApiInvokeHandler(electronApp, 'getSimilarSounds', file, 5);
    expect(await getSimilar('Test Sounds/Mp3/gun_rifleShot_03.wav')).toEqual([
      { path: doors, similarity: expect.closeTo(0.6), seconds: undefined },
    ]);
    expect(await getSimilar('Test Sounds/brick_wall.png')).toEqual([]);
    expect(await getSimilar('../secret.wav')).toEqual([]);
  });

  test('Searches by sound in the app', async () => {
    const search = async (query: string, page = 0, bySound = false) =>
      (await ipcMainApiInvokeHandler(electronApp, 'search', query, [], page, bySound)) as {
        nodes: SearchEntryResult[];
        count: number;
      };
    const similar = await search('similar:Test Sounds/Mp3/gun_rifleShot_03.wav');
    expect(similar).toMatchObject({
      count: 1,
      nodes: [
        {
          id: path.join('Test Sounds', 'Doors', 'gun_rifleShot_03.wav'),
          soundSimilarity: expect.closeTo(0.6),
        },
      ],
    });
    expect((await search('similar:Test Sounds/brick_wall.png')).count).toBe(0);
    expect((await search('similar:../secret.wav')).count).toBe(0);
    // There's no model to compare text with, so only names are searched
    expect((await search('rifle', 0, true)).count).toBe(0);
    expect((await search('rifle')).count).toBe(3);
  });

  test('Saves audio previews when there are no thumbnails yet', async () => {
    const thumbnails = path.join(projectDir, '.cache', 'thumbnails');
    rmSync(thumbnails, { recursive: true, force: true });
    const image = await sharp({
      create: { width: 8, height: 8, channels: 3, background: 'red' },
    })
      .png()
      .toBuffer();
    await ipcMainApiInvokeHandler(
      electronApp,
      'saveAudioPreview',
      'Test Sounds/Wav/gun_rifleShot_03.wav',
      `data:image/png;base64,${image.toString('base64')}`,
    );
    expect(readdirSync(thumbnails)).toHaveLength(1);

    // Paths of 260 characters or more can't be written on Windows. The file isn't an asset, so
    // that nothing else is indexed.
    const long = path.join('Long', 'Music '.repeat(30), 'Looped (Short2) '.repeat(10));
    const longFiles = [`${long}.txt`, `${long} 2.txt`];
    mkdirSync(path.join(projectDir, path.dirname(longFiles[0])), { recursive: true });
    await Promise.all(
      longFiles.map(async (file) => {
        writeFileSync(path.join(projectDir, file), 'not a sound');
        await ipcMainApiInvokeHandler(
          electronApp,
          'saveAudioPreview',
          file.replaceAll(path.sep, '/'),
          `data:image/png;base64,${image.toString('base64')}`,
        );
      }),
    );
    rmSync(path.join(projectDir, 'Long'), { recursive: true, force: true });
    const names = readdirSync(thumbnails);
    expect(names).toHaveLength(3);
    names.forEach((name) => {
      expect(path.join(thumbnails, name).length).toBeLessThan(260);
      expect(name).toMatch(/\.webp$/);
    });
  });

  test('Leaves sound search off until it is started', async () => {
    expect(await ipcMainApiInvokeHandler(electronApp, 'getSoundSearchStatus')).toMatchObject({
      state: 'off',
      modelReady: false,
      indexed: 2,
      total: 2,
    });
    // Text can't be compared without the model, but the rest of the search has to work
    expect((await callTool('search_assets', { query: 'rifle', mode: 'sound' })).isError).toBe(true);
    const { results } = await callJsonTool('search_assets', { query: 'rifle' });
    expect(results.length).toBeGreaterThan(0);
  });

  test('Previews images', async () => {
    const result = await callTool('preview_asset', { id: 'Test Sounds/brick_wall.png' });
    expect(result.content[0]).toMatchObject({ type: 'image', mimeType: 'image/webp' });
    const image = await sharp(Buffer.from(result.content[0].data, 'base64')).metadata();
    expect(image).toMatchObject({ width: 768, height: 384 });
  });

  test('Keeps other files out of reach', async () => {
    const ids = ['../secret.wav', path.join(tempDir, 'secret.wav'), 'dam-database.db'];
    const results = await Promise.all(ids.map((id) => callTool('get_asset', { ids: [id] })));
    results.forEach((result) => expect(result.isError).toBe(true));
  });

  test('Manages collections', async () => {
    const wav = path.join('Test Sounds', 'Wav', 'gun_rifleShot_03.wav');
    const image = path.join('Test Sounds', 'brick_wall.png');
    expect(await callJsonTool('list_collections')).toEqual([]);
    const created = await callJsonTool('create_collection', {
      name: 'Guns',
      description: 'For the shooting range',
      ids: ['Test Sounds/Wav/gun_rifleShot_03.wav'],
    });
    expect(created).toMatchObject({ name: 'Guns', itemCount: 1 });
    // Also by name, and files already in it are skipped
    expect(
      await callJsonTool('add_to_collection', { collection: 'guns', ids: [wav, image] }),
    ).toEqual({ added: 1 });
    expect(await callJsonTool('get_collection', { collection: created.id, limit: 1 })).toEqual({
      id: created.id,
      name: 'Guns',
      description: 'For the shooting range',
      itemCount: 2,
      nextOffset: 1,
      items: [{ id: wav, type: 'Audio' }],
    });
    // The app sees what agents change
    const inApp = (await ipcMainApiInvokeHandler(electronApp, 'getCollection', created.id)) as any;
    expect(inApp.items.map((i: any) => i.path)).toEqual([wav, image]);

    // Only indexed files
    const errors = await Promise.all([
      callTool('add_to_collection', { collection: 'Guns', ids: ['../secret.wav'] }),
      callTool('add_to_collection', { collection: 'Guns', ids: ['Test Sounds'] }),
      callTool('add_to_collection', { collection: 'Nothing', ids: [wav] }),
      callTool('create_collection', { name: 'GUNS' }),
    ]);
    errors.forEach((result) => expect(result.isError).toBe(true));

    expect(
      await callJsonTool('update_collection', { collection: 'Guns', name: 'Rifles' }),
    ).toMatchObject({ name: 'Rifles', description: 'For the shooting range' });
    expect(
      await callJsonTool('remove_from_collection', { collection: 'Rifles', ids: [image] }),
    ).toEqual({ removed: 1 });
    expect(await callJsonTool('list_collections')).toEqual([
      expect.objectContaining({ name: 'Rifles', itemCount: 1 }),
    ]);
    await callJsonTool('delete_collection', { collection: 'Rifles' });
    expect(await callJsonTool('list_collections')).toEqual([]);
  });

  test('Stops and replaces tokens', async () => {
    const oldToken = status.token!;
    await ipcMainApiInvokeHandler(electronApp, 'resetMcpToken');
    status = await getStatus();
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
    expect((await post(ping, { Authorization: `Bearer ${oldToken}` })).status).toBe(401);
    expect((await post(ping)).status).toBe(200);
    await ipcMainApiInvokeHandler(electronApp, 'setSetting', 'mcpEnabled', false);
    expect(await getStatus()).toMatchObject({ running: false });
    await expect(post(ping)).rejects.toThrow();
  });
});
