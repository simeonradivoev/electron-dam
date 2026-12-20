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
    /** Whether it has a metadata file, when the walk that found it knows */
    hasMetadata?: boolean;
  }

  /** A copy of some content, on disk or inside a zip file */
  interface DuplicateCopy {
    path: string;
    size: number;
    /** The pack it belongs to: its bundle, the zip it's in, or its folder in the project */
    pack: string;
    /** Inside a zip file, so it can only be removed with the whole zip */
    inZip: boolean;
    hasMetadata: boolean;
  }

  /** Files with the same content */
  interface DuplicateFileGroup {
    id: string;
    size: number;
    copies: DuplicateCopy[];
    /** The copy suggested to keep, never one inside a zip */
    keep: string;
    /** The copies suggested to remove: those not in a zip, other than the one kept */
    remove: string[];
  }

  interface DuplicatePack {
    id: string;
    isZip: boolean;
    isBundle: boolean;
    files: number;
    size: number;
    /** How many of its files have a copy in another pack */
    copiedElsewhere: number;
    /** The pack holding the most of its files, and how many */
    closest?: { id: string; files: number; shared: number };
    hasMetadata: boolean;
    /** Suggested for removal: another pack that stays has all its files */
    suggested: boolean;
    /** Some of the files it holds that the app doesn't list, which would be lost with it */
    unmanaged?: string[];
  }

  interface SimilarSoundPair {
    a: string;
    b: string;
    /** Cosine similarity of the sound index's vectors, from 0 to 1 */
    similarity: number;
  }

  interface DuplicatesScan {
    created: number;
    projectDir: string;
    assets: number;
    files: DuplicateFileGroup[];
    packs: DuplicatePack[];
    similarSounds: SimilarSoundPair[];
    /** Sounds with a vector in the sound index, the rest can't be compared */
    soundsIndexed: number;
    soundsTotal: number;
    /** Project-relative path of the written report */
    reportPath?: string;
  }

  type DuplicateRemovalKind = 'file' | 'pack' | 'similar';

  interface DuplicateRemoval {
    kind: DuplicateRemovalKind;
    path: string;
    /** The copy that has to remain. For files any identical copy does, if this one is gone. */
    keep?: string;
  }

  interface DuplicateRemovalResult {
    removed: { path: string; kind: DuplicateRemovalKind; keptCopy?: string; size: number }[];
    skipped: { path: string; kind: DuplicateRemovalKind; reason: string }[];
    reportPath?: string;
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
    /** Processed by an older version, which didn't measure what similar sounds are compared by */
    unmeasured: number;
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
  interface SimilarSound {
    path: string;
    similarity: number;
    /** Missing until it was measured */
    seconds?: number;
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

  /** Nodes come from a walk that doesn't read stats (they are zero) or look inside zip files */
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

  /** A list of assets the user put together for later, kept in the project's database */
  interface AssetCollectionSummary {
    id: string;
    name: string;
    description?: string;
    itemCount: number;
    createdAt: number;
    updatedAt: number;
  }
  interface AssetCollectionItem {
    /** Project-relative path */
    path: string;
    addedAt: number;
    fileType?: FileType;
    /** The file was moved or removed since it was added */
    missing: boolean;
  }
  interface AssetCollection extends Omit<AssetCollectionSummary, 'itemCount'> {
    items: AssetCollectionItem[];
  }

  type MatchingKeys<Source, Value> = {
    [Key in keyof Source]: Source[Key] extends Value ? Key : never;
  }[keyof Source];
}
