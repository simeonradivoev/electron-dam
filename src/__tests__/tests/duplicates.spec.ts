import { randomBytes } from 'crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { test, expect, _electron as electron, ElectronApplication } from '@playwright/test';
import JSZip from 'jszip';
import ipcMainApiInvokeHandler from './utils';

const mainPath = path.join(__dirname, '../../../release/app/dist/main/main.js');

test.describe.serial('Duplicates', () => {
  let app: ElectronApplication;
  const tempDir = mkdtempSync(path.join(tmpdir(), 'electron-dam-duplicates-'));
  const projectDir = path.join(tempDir, 'project');
  const trashDir = path.join(tempDir, 'trash');

  const p = (...parts: string[]) => path.join('Audio', ...parts);
  const inProject = (relative: string) => existsSync(path.join(projectDir, relative));
  const inTrash = (relative: string) => existsSync(path.join(trashDir, relative));
  const write = (relative: string, content: Buffer | string) => {
    mkdirSync(path.dirname(path.join(projectDir, relative)), { recursive: true });
    writeFileSync(path.join(projectDir, relative), content);
  };

  // Larger than what is read to tell files apart before reading them whole
  const one = randomBytes(100 * 1024);
  const two = randomBytes(100 * 1024);
  const three = randomBytes(100 * 1024);
  const four = randomBytes(100 * 1024);
  // The same size and start as `four`, but not the same
  const almostFour = Buffer.concat([four.subarray(0, 90 * 1024), randomBytes(10 * 1024)]);

  test.beforeAll(async () => {
    // Pack A only has files that are in pack B too
    write(p('Pack A', 'bundle.json'), '{"name":"A"}');
    write(p('Pack A', 'one.wav'), one);
    write(p('Pack A', 'two.wav'), two);
    write(p('Pack A', 'two.wav.dam'), '{"tags":["kept with it"]}');
    write(p('Pack B', 'bundle.json'), '{"name":"B"}');
    write(p('Pack B', 'one.wav'), one);
    write(p('Pack B', 'two.wav'), two);
    write(p('Pack B', 'three.wav'), three);
    write(p('Pack C', 'bundle.json'), '{"name":"C"}');
    write(p('Pack C', 'copy of three.wav'), three);
    write(p('Pack C', 'four.wav'), four);
    // All its files have copies, but it holds one the app doesn't list
    write(p('Pack D', 'bundle.json'), '{"name":"D"}');
    write(p('Pack D', 'one.wav'), one);
    write(p('Pack D', 'two.wav'), two);
    write(p('Pack D', 'notes.xyz'), 'Only here');
    write(p('Loose', 'almost four.wav'), almostFour);
    const zip = new JSZip();
    zip.file('one.wav', one);
    zip.file('two.wav', two);
    write(p('Pack.zip'), await zip.generateAsync({ type: 'nodebuffer' }));

    app = await electron.launch({
      args: [mainPath, `--user-data-dir=${path.join(tempDir, 'user')}`],
      env: {
        DAM_PROJECT_DIR: projectDir,
        DAM_TEST_TRASH_DIR: trashDir,
        NODE_ENV: 'development',
        START_MINIMIZED: 'true',
      },
    });
    await app.firstWindow();
  });

  test.afterAll(async () => {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  let scan: DuplicatesScan;

  test('Finds identical files and packs', async () => {
    scan = (await ipcMainApiInvokeHandler(app, 'scanDuplicates')) as DuplicatesScan;

    const packs = Object.fromEntries(scan.packs.map((pack) => [pack.id, pack]));
    expect(Object.keys(packs).sort()).toEqual(
      [p('Pack A'), p('Pack B'), p('Pack D'), p('Pack.zip')].sort(),
    );
    expect(packs[p('Pack A')].suggested).toBe(true);
    expect(packs[p('Pack.zip')].suggested).toBe(true);
    expect(packs[p('Pack.zip')].isZip).toBe(true);
    // Its files are spread over packs A and C, none of which has all of them
    expect(packs[p('Pack B')].suggested).toBe(false);
    expect(packs[p('Pack B')].copiedElsewhere).toBe(3);
    // Would lose notes.xyz
    expect(packs[p('Pack D')].suggested).toBe(false);

    const threes = scan.files.find((group) =>
      group.copies.some((c) => c.path.endsWith('three.wav')),
    );
    // Kept in the larger pack
    expect(threes?.keep).toBe(p('Pack B', 'three.wav'));
    expect(threes?.remove).toEqual([p('Pack C', 'copy of three.wav')]);

    const ones = scan.files.find((group) => group.keep.endsWith('one.wav'));
    expect(ones?.copies.filter((c) => c.inZip)).toHaveLength(1);
    // Never one in a pack that is suggested for removal
    expect(ones?.keep).not.toContain('Pack A');
    // Its pack is suggested, and the tags would go with it
    const twos = scan.files.find((group) => group.keep.endsWith('two.wav'));
    expect(twos?.copies.find((c) => c.path === p('Pack A', 'two.wav'))?.hasMetadata).toBe(true);

    // Same size and start, but different
    expect(
      scan.files.some((group) => group.copies.some((c) => c.path.includes('almost four'))),
    ).toBe(false);

    expect(scan.reportPath).toBeTruthy();
    const report = readFileSync(path.join(projectDir, scan.reportPath!), 'utf8');
    expect(report).toContain('## Steps');
    expect(report).toContain('Pack A');
  });

  test('Removes only what keeps a copy', async () => {
    const result = (await ipcMainApiInvokeHandler(app, 'removeDuplicates', [
      { kind: 'pack', path: p('Pack A') },
      { kind: 'file', path: p('Pack C', 'copy of three.wav'), keep: p('Pack B', 'three.wav') },
      { kind: 'pack', path: p('Pack D') },
      { kind: 'file', path: p('Loose', 'almost four.wav') },
    ])) as DuplicateRemovalResult;

    expect(result.removed.map((r) => r.path).sort()).toEqual(
      [p('Pack A'), p('Pack C', 'copy of three.wav')].sort(),
    );
    expect(result.skipped.map((s) => s.path).sort()).toEqual(
      [p('Loose', 'almost four.wav'), p('Pack D')].sort(),
    );
    expect(inTrash(p('Pack A', 'two.wav.dam'))).toBe(true);
    expect(inProject(p('Pack A'))).toBe(false);
    expect(inTrash(p('Pack C', 'copy of three.wav'))).toBe(true);
    expect(inProject(p('Pack D', 'notes.xyz'))).toBe(true);
    expect(inProject(p('Loose', 'almost four.wav'))).toBe(true);
    expect(inProject(p('Pack B', 'three.wav'))).toBe(true);
    expect(readFileSync(path.join(projectDir, result.reportPath!), 'utf8')).toContain(
      'copy of three.wav',
    );
  });

  test('Never removes the last copy', async () => {
    const result = (await ipcMainApiInvokeHandler(app, 'removeDuplicates', [
      // Its only copy was removed before
      { kind: 'file', path: p('Pack B', 'three.wav') },
      { kind: 'pack', path: p('Pack.zip') },
      { kind: 'file', path: p('Pack B', 'one.wav') },
      { kind: 'file', path: p('Pack D', 'one.wav') },
    ])) as DuplicateRemovalResult;

    expect(result.removed.map((r) => r.path).sort()).toEqual(
      [p('Pack.zip'), p('Pack B', 'one.wav')].sort(),
    );
    expect(result.skipped.map((s) => s.path).sort()).toEqual(
      [p('Pack B', 'three.wav'), p('Pack D', 'one.wav')].sort(),
    );
    expect(inProject(p('Pack B', 'three.wav'))).toBe(true);
    expect(inProject(p('Pack D', 'one.wav'))).toBe(true);

    // What is gone isn't listed anymore
    const after = (await ipcMainApiInvokeHandler(app, 'getDuplicatesScan')) as DuplicatesScan;
    expect(after.packs.map((pack) => pack.id)).not.toContain(p('Pack.zip'));
    expect(after.files.some((g) => g.copies.some((c) => c.path === p('Pack B', 'one.wav')))).toBe(
      false,
    );
  });
});
