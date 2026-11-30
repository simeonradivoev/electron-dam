/* eslint import/prefer-default-export: off */
import { copyFile } from 'fs/promises';
import { Format } from './formats';
import { readStoredFile, writeStoredFile } from './json-file';

/**
 * Upgrades the settings file before anything reads it. Reading validates all of it, and drops what
 * the schema doesn't know. The previous file is kept next to it.
 */
export async function migrateSettings(file: string, format: Format) {
  // Anything unreadable has no version to upgrade from, the store reports it when it's loaded
  const data = await readStoredFile(file, new Format([])).catch(() => null);
  if (!data || format.versionOf(data) >= format.version) {
    return false;
  }
  await copyFile(file, `${file}.v${format.versionOf(data)}.bak`);
  await writeStoredFile(file, format, format.upgrade(data));
  return true;
}
