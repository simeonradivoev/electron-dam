/** Any stored JSON object, as its shape depends on the version that wrote it */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type StoredData = Record<string, any>;

/**
 * Upgrades data by exactly one version. Must not depend on anything but the data, and must keep
 * fields it doesn't know about.
 */
export type FormatStep = (data: StoredData) => StoredData;

/** Data without a version is in the first format */
const FIRST_VERSION = 1;

/**
 * A format is just the steps that were needed to get to it. The first step upgrades from version 1
 * to 2, the second from 2 to 3 and so on. Released steps must never be changed or removed.
 */
export class Format {
  constructor(
    private readonly steps: FormatStep[],
    private readonly versionKey = 'formatVersion',
  ) {}

  get version() {
    return FIRST_VERSION + this.steps.length;
  }

  versionOf(data: StoredData): number {
    const version = data[this.versionKey];
    return Number.isInteger(version) && version >= FIRST_VERSION ? version : FIRST_VERSION;
  }

  isNewer(data: StoredData) {
    return this.versionOf(data) > this.version;
  }

  /** Returns data in the current format. Data from a newer version of the app is left as it is. */
  upgrade(data: StoredData, from = this.versionOf(data), stamp = true): StoredData {
    if (from >= this.version) {
      return data;
    }
    const upgraded = this.steps
      .slice(from - FIRST_VERSION)
      .reduce((current, step) => step(current), structuredClone(data));
    return stamp ? this.stamp(upgraded) : upgraded;
  }

  /** The first format has no version, so that nothing has to be rewritten to get one */
  stamp(data: StoredData): StoredData {
    return this.version > FIRST_VERSION ? { ...data, [this.versionKey]: this.version } : data;
  }
}

/** `<file>.<ext>.dam` */
export const assetFormat = new Format([]);

/** `bundle.json`, `<name>.zip.bundle.json` and virtual bundles */
export const bundleFormat = new Format([]);

/** The settings store. Keep `settingsVersion` in StoreSchemaZod, or it's dropped when read. */
export const settingsFormat = new Format([], 'settingsVersion');
