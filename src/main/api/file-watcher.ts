import path from 'path';
import log from 'electron-log/main';
// Electron reads paths with .asar in them as archives, and fails on the user's own .asar files
import fs from 'original-fs';

export type WatchEvent =
  | { type: 'add' | 'change' | 'unlink'; path: string }
  | { type: 'addDir' | 'unlinkDir'; path: string };

/** How long a path has to stay unchanged before it's reported, so writes have finished */
const settleTime = 300;
/** How long a path can keep changing before it is reported anyway */
const maxWait = 10000;

interface Pending {
  timer: NodeJS.Timeout;
  /** It was created, removed or renamed, rather than only written to */
  renamed: boolean;
  firstSeen: number;
  lastSize?: number;
}

/**
 * Watches a folder and everything in it with one native handle, so it starts at once even on large
 * libraries. Events are reported once a path stopped changing. Paths are relative to the folder.
 *
 * Native events don't say what changed, so they are worked out from what is there afterwards:
 * a path that appeared is reported as added (a file replaced by renaming another over it is too),
 * and one that is gone as removed. A folder that appears is walked, as nothing is reported for what
 * it holds. What a removed folder held isn't reported either, only the folder.
 */
export default function watchFolder(
  root: string,
  ignored: (relativePath: string) => boolean,
  onEvent: (event: WatchEvent) => void,
): () => void {
  const pending = new Map<string, Pending>();
  /** Folders seen, so that their removal can be told from that of a file */
  const knownFolders = new Set<string>();
  let closed = false;

  async function walkAdded(relativeFolder: string) {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(path.join(root, relativeFolder), { withFileTypes: true });
    } catch {
      return;
    }
    // eslint-disable-next-line no-restricted-syntax
    for (const entry of entries) {
      if (closed) return;
      const relative = path.join(relativeFolder, entry.name);
      if (!ignored(relative)) {
        if (entry.isDirectory()) {
          knownFolders.add(relative);
          onEvent({ type: 'addDir', path: relative });
          // eslint-disable-next-line no-await-in-loop
          await walkAdded(relative);
        } else {
          onEvent({ type: 'add', path: relative });
        }
      }
    }
  }

  async function settle(relative: string) {
    const entry = pending.get(relative);
    if (!entry || closed) return;

    let stats: fs.Stats | undefined;
    try {
      stats = await fs.promises.stat(path.join(root, relative));
    } catch {
      stats = undefined;
    }
    if (closed) return;

    // Still being written
    if (
      stats?.isFile() &&
      stats.size !== entry.lastSize &&
      Date.now() - entry.firstSeen < maxWait
    ) {
      entry.lastSize = stats.size;
      entry.timer = setTimeout(() => settle(relative), settleTime);
      return;
    }
    pending.delete(relative);

    if (!stats) {
      if (knownFolders.delete(relative)) {
        onEvent({ type: 'unlinkDir', path: relative });
      } else {
        onEvent({ type: 'unlink', path: relative });
      }
    } else if (stats.isDirectory()) {
      // Folders get change events whenever what they hold changes
      if (entry.renamed && !knownFolders.has(relative)) {
        knownFolders.add(relative);
        onEvent({ type: 'addDir', path: relative });
        await walkAdded(relative);
      }
    } else if (stats.isFile()) {
      onEvent({ type: entry.renamed ? 'add' : 'change', path: relative });
    }
  }

  let watcher: fs.FSWatcher;
  try {
    watcher = fs.watch(root, { recursive: true, persistent: true }, (eventType, filename) => {
      if (!filename || closed) return;
      const relative = path.normalize(filename.toString());
      if (ignored(relative)) return;
      const existing = pending.get(relative);
      if (existing) {
        clearTimeout(existing.timer);
        existing.renamed ||= eventType === 'rename';
        existing.timer = setTimeout(() => settle(relative), settleTime);
      } else {
        pending.set(relative, {
          renamed: eventType === 'rename',
          firstSeen: Date.now(),
          timer: setTimeout(() => settle(relative), settleTime),
        });
      }
    });
  } catch (error) {
    log.error(`Could not watch ${root}`, error);
    return () => {};
  }
  watcher.on('error', (error) => log.error(`Error watching ${root}`, error));

  return () => {
    closed = true;
    pending.forEach((p) => clearTimeout(p.timer));
    pending.clear();
    watcher.close();
  };
}
