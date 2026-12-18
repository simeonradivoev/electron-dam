import path from 'path';
import SevenZip from '7z-wasm';

/**
 * Extracts an archive in its own process, as 7-Zip doesn't return until it's done and would freeze
 * the app. Started by archive.ts with the archive and the folder to extract to.
 */

export interface ArchiveWorkerMessage {
  /** From 0 to 1, sent while extracting */
  progress?: number;
  isDone?: boolean;
  error?: string;
}

const send = (message: ArchiveWorkerMessage) => process.parentPort.postMessage(message);

/**
 * 7-Zip thinks it's on Linux, where these are normal characters. On Windows they can't be in names,
 * and a backslash would lead out of the folder.
 */
const toSafeName = (name: string) =>
  name.replace(/[<>:"\\|?*\p{Cc}]/gu, '_').replace(/[. ]+$/, '') || '_';

type NodeOps = Record<string, (...args: unknown[]) => unknown>;

function makeNamesSafe(ops: NodeOps) {
  // All that take a parent and a name
  ['lookup', 'mknod', 'symlink', 'unlink', 'rmdir'].forEach((op) => {
    const original = ops[op];
    ops[op] = (parent, name, ...args) => original(parent, toSafeName(name as string), ...args);
  });
  const { rename } = ops;
  ops.rename = (node, parent, name) => rename(node, parent, toSafeName(name as string));
}

async function extract(archive: string, destination: string): Promise<ArchiveWorkerMessage> {
  let output = '';
  let reported = 0;
  const errors: string[] = [];
  const sevenZip = await SevenZip({
    // Progress is written over itself in one line, such as ` 42% 7 - name`
    stdout: (char) => {
      output = `${output}${String.fromCharCode(char)}`.slice(-5);
      const percent = Number(/(\d+)%$/.exec(output)?.[1] ?? 0);
      if (percent > reported) {
        reported = percent;
        send({ progress: percent / 100 });
      }
    },
    printErr: (line) => errors.push(line),
  });
  // Electron reads .asar files as folders, which archives can have too. 7-Zip was loaded from one.
  process.noAsar = true;
  makeNamesSafe((sevenZip.NODEFS as unknown as { node_ops: NodeOps }).node_ops);

  // It only sees these two folders
  sevenZip.FS.mkdir('/in');
  sevenZip.FS.mkdir('/out');
  sevenZip.FS.mount(sevenZip.NODEFS, { root: path.dirname(archive) }, '/in');
  sevenZip.FS.mount(sevenZip.NODEFS, { root: destination }, '/out');

  try {
    // Without a password it would wait for one to be typed
    const args = ['x', `/in/${path.basename(archive)}`, '-o/out', '-y', '-p', '-bsp1'];
    // The types say it returns nothing
    const code = sevenZip.callMain(args) as unknown as number;
    // 1 is for warnings, the files are still there
    if (code === 0 || code === 1) return { isDone: true };
  } catch (error) {
    // Errors in 7-Zip are thrown as the number of an address, those of the file system are better
    if (error instanceof Error) errors.unshift(`ERROR: ${error.message}`);
  }
  const reason = errors.find((line) => /^ERROR: (?!\/in\/)/.test(line))?.replace('ERROR: ', '');
  return {
    error: `It may be damaged, incomplete or need a password${reason ? ` (${reason})` : ''}`,
  };
}

const [archive, destination] = process.argv.slice(2);
extract(archive, destination)
  .catch((error): ArchiveWorkerMessage => ({ error: `${error?.message ?? error}` }))
  .then(send)
  .catch(() => process.exit(1));
