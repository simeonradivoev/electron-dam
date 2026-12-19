/* eslint-disable no-await-in-loop, max-classes-per-file */
import { randomUUID } from 'crypto';
import { open, readFile, rename, rm } from 'fs/promises';
import { setTimeout } from 'timers/promises';
import { Format, StoredData } from './formats';

/** A stored file that must not be overwritten */
export class StoredFileError extends Error {}

export class UnreadableFileError extends StoredFileError {
  constructor(file: string) {
    super(`${file} is damaged and was left unchanged. Fix or delete it to continue.`);
  }
}

export class NewerFileError extends StoredFileError {
  constructor(file: string) {
    super(`${file} was written by a newer version of the app. Update the app to change it.`);
  }
}

const RENAME_ATTEMPTS = 6;

/** On Windows renaming fails while another program, like an antivirus, has the file open */
export async function renameWithRetry(from: string, to: string) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const retry = ['EPERM', 'EACCES', 'EBUSY'].includes(
        (error as NodeJS.ErrnoException).code ?? '',
      );
      if (!retry || attempt >= RENAME_ATTEMPTS) {
        throw error;
      }
      await setTimeout(20 * 2 ** attempt);
    }
  }
}

/** Whether it's a file that {@link writeFileAtomic} writes to before it replaces the real one */
export function isTempFile(file: string) {
  return /\.[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}\.tmp$/i.test(file);
}

/** Replaces the file in one step, so a crash leaves either the old or the new contents */
export async function writeFileAtomic(file: string, contents: string) {
  const tempFile = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await open(tempFile, 'w');
    try {
      await handle.writeFile(contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWithRetry(tempFile, file);
  } catch (error) {
    await rm(tempFile, { force: true });
    throw error;
  }
}

/**
 * Reads the file in the current format, or null if there is no file.
 * @throws UnreadableFileError if there is a file but it isn't a JSON object
 */
export async function readStoredFile(file: string, format: Format): Promise<StoredData | null> {
  let text: string;
  try {
    text = (await readFile(file, 'utf8')).replace(/^\u{FEFF}/u, '');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  if (!text.trim()) {
    // There is nothing in it to lose
    return {};
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new UnreadableFileError(file);
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new UnreadableFileError(file);
  }
  return format.upgrade(data);
}

/**
 * @throws NewerFileError if the data came from a newer version of the app
 */
export async function writeStoredFile(file: string, format: Format, data: StoredData) {
  if (format.isNewer(data)) {
    throw new NewerFileError(file);
  }
  await writeFileAtomic(file, JSON.stringify(format.stamp(data)));
}
