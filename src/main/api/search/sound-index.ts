import { existsSync } from 'fs';
import { mkdir, readFile, rename, stat, writeFile } from 'fs/promises';
import path from 'path';
import log from 'electron-log/main';
import { dot } from './sound-scoring';
import type { SoundTraits } from './sound-traits';

/** What a sound is stored under, together with the state of the file it was made from */
export interface SoundEntry {
  /** Identifies the sound, shared by copies of it in other formats */
  key: string;
  path: string;
  size: number;
  mtimeMs: number;
  /** Files that could not be read are kept so that they aren't retried every time */
  failed?: boolean;
  /** Why it failed, older indexes don't have it */
  error?: string;
  /** Missing in older indexes until they're measured, which doesn't need the model */
  traits?: SoundTraits;
  /** Can't be measured, like silence */
  unmeasurable?: boolean;
}

export type StoredSound = SoundEntry & { vector?: Float32Array };
export type EmbeddedSound = SoundEntry & { vector: Float32Array };

export const needsTraits = ({ vector, traits, unmeasurable }: StoredSound) =>
  !!vector && !traits && !unmeasurable;

interface SoundIndexHeader {
  version: number;
  model: string;
  entries: SoundEntry[];
}

const VERSION = 1;
const FLOAT_BYTES = Float32Array.BYTES_PER_ELEMENT;

/**
 * The embeddings of all sounds in a project. They can always be made again, so they're kept in the
 * cache folder and not in the metadata next to the files.
 *
 * The file is the length of the JSON header, the header, and then the vectors of all entries that
 * have one. It's a single file so that the two can't get mixed up.
 */
export class SoundIndex {
  private entries = new Map<string, StoredSound>();

  public readonly filePath: string;

  constructor(
    projectDir: string,
    private readonly model: string,
    private readonly dimensions: number,
  ) {
    this.filePath = path.join(projectDir, '.cache', 'soundIndex.bin');
  }

  async load() {
    if (!existsSync(this.filePath)) {
      return;
    }
    try {
      const file = await readFile(this.filePath);
      const headerEnd = 4 + file.readUInt32LE(0);
      const header: SoundIndexHeader = JSON.parse(file.toString('utf8', 4, headerEnd));
      // Copied because the numbers have to be aligned in memory
      const vectors = new Float32Array(new Uint8Array(file.subarray(headerEnd)).buffer);
      const stored = header.entries.filter((entry) => !entry.failed);
      if (
        header.version !== VERSION ||
        header.model !== this.model ||
        vectors.length !== stored.length * this.dimensions
      ) {
        return;
      }
      header.entries.forEach((entry) => this.entries.set(entry.key, entry));
      stored.forEach((entry, i) => {
        this.entries.set(entry.key, {
          ...entry,
          vector: vectors.subarray(i * this.dimensions, (i + 1) * this.dimensions),
        });
      });
    } catch (error) {
      log.error('Could not load sound index', error);
      this.entries.clear();
    }
  }

  async save() {
    const all = Array.from(this.entries.values());
    const stored = all.filter((entry) => entry.vector);
    const vectors = new Float32Array(stored.length * this.dimensions);
    stored.forEach((entry, i) => vectors.set(entry.vector!, i * this.dimensions));
    const header: SoundIndexHeader = {
      version: VERSION,
      model: this.model,
      entries: all.map((entry) => ({ ...entry, vector: undefined })),
    };
    const headerBytes = Buffer.from(JSON.stringify(header));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(headerBytes.length);

    await mkdir(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.tmp`;
    await writeFile(
      tempPath,
      Buffer.concat([
        length,
        headerBytes,
        Buffer.from(vectors.buffer, 0, vectors.length * FLOAT_BYTES),
      ]),
    );
    await rename(tempPath, this.filePath);
  }

  isCurrent(entry: SoundEntry) {
    const existing = this.entries.get(entry.key);
    return (
      existing?.path === entry.path &&
      existing.size === entry.size &&
      existing.mtimeMs === entry.mtimeMs
    );
  }

  set(entry: SoundEntry, vector: Float32Array | undefined) {
    // Moved to the end, so that the order is the one they were processed in
    this.entries.delete(entry.key);
    this.entries.set(entry.key, { ...entry, vector, failed: vector ? undefined : true });
  }

  setTraits(key: string, traits: SoundTraits | undefined) {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.set(key, { ...entry, traits, unmeasurable: traits ? undefined : true });
    }
  }

  /** In the order they were processed */
  getEntries() {
    return Array.from(this.entries.values());
  }

  /** Removes everything that isn't in the given keys */
  retain(keys: Set<string>) {
    const unused = Array.from(this.entries.keys()).filter((key) => !keys.has(key));
    unused.forEach((key) => this.entries.delete(key));
    return unused.length;
  }

  getEntry(key: string) {
    return this.entries.get(key);
  }

  getVector(key: string) {
    return this.entries.get(key)?.vector;
  }

  get size() {
    return Array.from(this.entries.values()).filter((entry) => entry.vector).length;
  }

  /** Sounds from before traits were stored with them */
  get unmeasuredCount() {
    return Array.from(this.entries.values()).filter(needsTraits).length;
  }

  get failedCount() {
    return Array.from(this.entries.values()).filter((entry) => entry.failed).length;
  }

  async getFileSize() {
    return (await stat(this.filePath).catch(() => undefined))?.size ?? 0;
  }

  /**
   * The closest sounds first. Vectors are normalized, so the dot product is the cosine similarity.
   * What adjust returns is added to it for the order only, and sounds it returns nothing for are
   * left out.
   */
  query(
    vector: Float32Array,
    limit: number,
    adjust: (sound: EmbeddedSound) => number | undefined = () => 0,
  ) {
    const results: { sound: EmbeddedSound; similarity: number; score: number }[] = [];
    this.entries.forEach((entry) => {
      if (entry.vector) {
        const sound = entry as EmbeddedSound;
        const adjustment = adjust(sound);
        if (adjustment !== undefined) {
          const similarity = dot(vector, sound.vector);
          results.push({ sound, similarity, score: similarity + adjustment });
        }
      }
    });
    return results
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ sound, similarity }) => ({ ...sound, similarity }));
  }
}
