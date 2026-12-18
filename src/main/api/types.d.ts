import { IconName } from '@blueprintjs/icons';
import { UpdateInfo } from 'electron-updater';
import { DBSchema } from 'idb';
import { IAudioMetadata } from 'music-metadata';
import { FileType, LoginProvider } from 'shared/constants';
import { IndexSchema } from './search/Orama';

declare global {
  interface FileTreeNode {
    isDirectory: boolean;
    isEmpty: boolean;
    bundlePath?: string;
    name: string;
    path: string;
    fileType?: FileType;
    stats: {
      size: number;
      ino: number;
      mtimeMs: number;
    };
    isArchived: boolean;
  }

  interface GlobalTagEntry {
    tag: string;
    count: number;
  }

  interface FileInfo {
    size: number;
    name: string;
    path: string;
    fileExt: string;
    fileType?: FileType;
    directory: string;
    hasMaterialLibrary: boolean;
    hasThumbnail: boolean;
    audioMetadata?: { peaks?: string } & IAudioMetadata;
    isDirectory: boolean;
    isZip?: boolean;
    previewPath?: string;
    bundlePath?: string;
    bundle?: {
      name: string;
      isParentBundle: boolean;
      bundle: BundleInfo;
    };
    readme?: string;
  }
  interface Bundle extends Tags, Description {
    sourceUrl?: string | undefined;
    licenseType?: string | undefined;
    // The source ID to look up downloads and other metadata from the source, like say Humble Bundle
    sourceId?: string;
    sourceType?: LoginProvider;
  }
  interface FileContents {
    info: FileInfo;
    contents: any;
  }
  interface Tags {
    tags?: string[];
  }
  interface Description {
    description?: string;
  }
  interface McpStatus {
    running: boolean;
    error?: string;
    url: string;
    token?: string;
  }
  interface SoundSearchStatus {
    state: 'off' | 'on' | 'paused';
    phase?: 'downloading' | 'indexing';
    /** The sound that's being processed */
    currentPath?: string;
    /** Sounds with at least one current embedding, and all sounds in the project */
    indexed: number;
    total: number;
    failed: number;
    /** Of the current run */
    soundsPerSecond?: number;
    secondsLeft?: number;
    downloadedBytes?: number;
    modelReady: boolean;
    modelBytes: number;
    indexBytes: number;
    resources?: SoundSearchResources;
  }
  interface IndexedSounds {
    /** How many match, as only some of them are returned */
    total: number;
    /** The last processed first */
    sounds: IndexedSound[];
  }
  interface IndexedSound {
    path: string;
    /** What it sounds like to the model. Missing until they're ready, empty if nothing fits. */
    labels?: string[];
    failed?: boolean;
    error?: string;
  }
  interface SoundSearchResources {
    /** Of the whole processor */
    cpuPercent: number;
    memoryBytes: number;
    totalMemoryBytes: number;
    device?: string;
    /** Of the whole computer, as it can't be measured per process */
    gpu?: { name: string; percent: number; memoryBytes: number; totalMemoryBytes: number };
  }
  interface VersionMetadata {
    version: string;
  }
  interface FileMetadata extends Tags, Description {
    /** Tags that were not added by the user, so that they can be generated again */
    generatedTags?: string[];
    embeddings?: {
      model: string;
      data: number[];
      hash: string;
    };
  }
  interface AudioMetadata extends FileMetadata {
    lastModified?: number;
    peaks?: string;
  }
  interface VirtualBundle extends Bundle {
    id: string;
    previewUrl?: string | undefined;
    name: string;
    date: Date;
  }
  interface BundleInfo {
    name: string;
    id: string;
    previewUrl?: string;
    isVirtual: boolean;
    bundle: Bundle;
    date: Date;
  }
  interface HomePageStats {
    bundleCount: number;
    virtualBundleCount: number;
    assetCount: number;
    assetsSize: number;
    missingBundlesCount: number;
    missingMetadataCount: number;
    missingEmbeddingsCount: number;
  }
  interface HomePageBundles {
    random: BundleInfo[];
    recent: BundleInfo[];
    stats: HomePageStats;
  }
  type FileDBValue = {
    selected: boolean | undefined;
    expanded: boolean | undefined;
    tags: string[] | undefined;
  };

  interface QueryDatabase extends DBSchema {
    queries: {
      key: string;
      value: string;
    };
  }

  interface FilesDB extends DBSchema {
    selected: {
      value: boolean;
      key: string;
    };
    expanded: {
      value: boolean;
      key: string;
    };
  }

  type TagInfo = {
    tag: string;
    isFromParent: boolean;
  };

  interface BundleMetadata {
    title?: string;
    description?: string;
    tags?: string[];
    preview?: string;
  }

  interface SearchEntrySchema {
    id: string;
    filename: string;
    description: string;
    path: string;
    isArchived: boolean;
    tags?: string[];
    /** Path split into plain words so parts of names like gun_rifleShot can be matched */
    keywords?: string;
    fileType?: FileType | undefined;
    bundleId?: string;
    embeddings?: number[];
    isVirtual: boolean;
    virtualPreview?: string;
  }

  interface SearchEntryResult extends SearchEntrySchema {
    score: number;
    /** How similar the sound itself is to what was searched for */
    soundSimilarity?: number;
  }

  export interface Task extends TaskMetadata {
    abortController?: AbortController;
    userData?: any;
    hash: number;
  }

  export interface TaskMetadata {
    id: string;
    label: string;
    status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELED';
    progress?: number;
    /** What the task is doing right now */
    detail?: string;
    error?: string;
    options: {
      blocking?: boolean;
      silent?: boolean;
      icon?: IconName;
      /** Id of what it works on, so that its progress can be shown there too */
      subject?: string;
    };
    userData?: any;
  }

  interface NodeRequire {
    context(
      path: string,
      deep?: boolean,
      filter?: RegExp,
    ): {
      keys(): string[];
      <T>(id: string): T;
    };
  }

  type AnyMetadata = FileMetadata & Tags & Description & IndexSchema & Bundle & AudioMetadata;

  type ProgressReporter = (progress: number, detail?: string) => void;

  interface FileLoaderRegistry {
    registerPre: (...indexers: FileIndexingHandler[]) => void;
    register: (...indexers: FileIndexingHandler[]) => void;
    /** Called once all files went through the indexers, not if that fails or gets cancelled */
    registerPost: (...handlers: (() => Promise<void>)[]) => void;
    /** @param force don't use cached indexes */
    index: (abort: AbortSignal, progress: ProgressReporter, force: boolean) => Promise<void>;
  }

  type FileIndexingHandler = (
    params: FileIndexerParams,
  ) => Promise<((node: FileTreeNode) => Promise<any>) | void>;

  export interface FileIndexerParams {
    projectDir: string;
    abort: AbortSignal;
    progress: ProgressReporter;
    force: boolean;
  }

  export interface VersionCheck {
    info: UpdateInfo;
    isUpdateAvailable: boolean;
  }

  export interface BundleImporter {
    import: (
      abort?: AbortSignal,
      progress?: ProgressReporter,
      options?: ImportOptions,
    ) => Promise<void>;
    isLoggedIn: () => Promise<boolean>;
    login: (credentials?: string) => Promise<void>;
    logout: () => Promise<void>;
    // Only for stores that let the user choose what to import
    getCollections?: () => Promise<ImportCollection[]>;
    // Only for providers in downloadableProviders
    getDownload?: (bundle: VirtualBundle, abort?: AbortSignal) => Promise<BundleDownload>;
  }

  export interface BundleDownload {
    url: string;
    /** The URL doesn't always end with it */
    fileName: string;
    headers?: Record<string, string>;
  }

  export interface UnityPackageInfo {
    path: string;
    name: string;
    size: number;
    /** Only packages of the store have one */
    productId?: string;
    publisher?: string;
    category?: string;
    version?: string;
    /** There is a folder or archive with it in the project already */
    inLibrary?: boolean;
  }

  export interface ImportCollection {
    id: string;
    name: string;
    count?: number;
  }

  export interface ImportOptions {
    /** Ids of the collections to import, or everything the user owns when missing */
    collections?: string[];
    includeGames?: boolean;
  }

  type MatchingKeys<Source, Value> = {
    [Key in keyof Source]: Source[Key] extends Value ? Key : never;
  }[keyof Source];
}
