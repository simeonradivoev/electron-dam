# CLAUDE.md

Guidance for Claude Code when working in this repository.

Electron DAM is a desktop digital asset manager for game assets (models, audio, images, video). It browses a user-chosen project folder, groups assets into "bundles", and adds previews, tags, AI metadata and hybrid semantic search. Electron 39 + React 18 + TypeScript, based on Electron React Boilerplate. Windows is the primary platform.

## Commands

```bash
npm install            # postinstall rebuilds native deps and builds the renderer DLLs into .erb/dll
npm start              # dev: renderer dev server on :4343, plus preload and main in watch mode
npm run build          # production main + preload + renderer into release/app/dist
npm run package        # build + installer into release/build/<os>, no publish
npm run publish        # build + upload a GitHub release; CI only
npm test               # Playwright Electron tests; run `npm run build` first
npx playwright test -g "Check Bundles Load"   # single test
npx tsc --noEmit --skipLibCheck -p .          # type check
npx eslint path/to/file.ts                    # lint only what you touched
npx prettier --check "src/**/*.{ts,tsx}"
```

- Type check with `--skipLibCheck`. Without it `tsc` reports errors that are all inside `node_modules`.
- The repo-wide `npm run lint` already fails with hundreds of existing errors. Don't add new ones, and don't mass-fix unrelated ones.
- `src/` is clean under Prettier; keep it that way (single quotes, 100 columns, sorted imports). The "unknown option" warnings for `braceStyle` and `organizeImportsSkipDestructiveCodeActions` are expected.
- Git LFS is required: the `.onnx` models and the husky hooks depend on it.
- The `jest` block in `package.json` is boilerplate leftover. There are no Jest tests.

### Tests

Tests are in `src/__tests__/tests`. They launch `release/app/dist/main/main.js` with `DAM_PROJECT_DIR` set to a temporary project and call IPC handlers directly through `ipcMainApiInvokeHandler`; there are no UI tests. `bundles.spec.ts` uses a copy of `src/__tests__/assets`; never open the tracked one, as the app saves to it. `mcp.spec.ts` talks to the MCP server over HTTP. `duplicates.spec.ts` sets `DAM_TEST_TRASH_DIR`, so removed files go to a folder instead of the Recycle Bin. `collections.spec.ts` covers the collections IPC and that they survive reopening the project. `migrations.spec.ts` opens old, damaged and newer projects, and `storage.spec.ts` and `sound-tags.spec.ts` test `src/main/storage` and `sound-tags.ts` without the app. `ASSETSTORE_CACHE_PATH` keeps them away from Unity's real downloads. Tests assert exact counts (e.g. 2 bundles), so fixture changes can break them.

### Environment variables

- `DAM_PROJECT_DIR`: overrides the stored project directory. Always go through `getProjectDir(store)` so it is respected.
- `DAM_TEST_TRASH_DIR`: tests only, duplicates removed are moved there instead of to the Recycle Bin.
- `START_MINIMIZED`, `DEBUG_PROD`, `PORT` (default 4343), `MAIN_ARGS`, `ANALYZE`.

## Layout

```
src/
  shared/constants.ts     IPC schema, settings, file formats; imported by every process
  main/
    main.ts               startup and window creation
    preload.ts            generates window.api / window.apiCallbacks from the IPC schema
    audio.ts              decode, mix down and resample audio
    audio-facts.ts        measurements that describe a sound to agents
    sound-worker.ts       separate process that runs CLAP, its own webpack entry
    archive-worker.ts     separate process that extracts archives with 7-Zip (7z-wasm), also an entry
    util.ts               FilePath, getProjectDir, ignore/support matchers, async helpers
    api/                  feature modules, each exporting Initialize*Api
      types.d.ts          global ambient types (FileTreeNode, BundleInfo, Task, ...)
      file-system-api.ts  traversal, metadata files, zip entries, index registry
      file-watcher.ts     one native recursive fs.watch for the project
      duplicates-api.ts   finds duplicate files, packs and sounds, removes them to the Recycle Bin
      collections-api.ts  collections of files kept for later, shared by IPC and MCP
      bundles-api.ts      bundle CRUD, download, export, home page stats
      bundles/            importers: Humble Bundle, Fab, Unity, itch.io (all but the first share store-importer.ts)
      file-info-api.ts    details for a single file
      database-api.ts     per-project LokiJS load, migrations, project API setup
      callbacks.ts        reacts to file events and keeps the search index in sync
      protocols.ts        app:// and thumb:// protocols
      cache/              LRU thumbnail cache
      search/             Orama index, embeddings, sound search (sound-*.ts), search IPC (serach-api.ts)
      audio-tagger.ts     labels of the bundled audio classifier (AudioSet)
      mcp/                local MCP server: HTTP protocol, tools, open project state
      generate-metadata-api.ts  tags/descriptions through transformers.js or Ollama
      import-metadata-api.ts    metadata scraped from URLs (puppeteer, cheerio, Ollama)
    managers/task-manager.ts    task queue with progress and cancellation
    storage/              versioned formats, atomic JSON files, migration runner; no Electron imports
    migrations/           project migrations, discovered with require.context
  renderer/
    index.tsx             hash router, QueryClient, IndexedDB
    App.tsx, App.scss     shell and all styles
    contexts/             AppContext (useApp), TasksContext (useTasks)
    components/           one folder per page or panel
    scripts/              helpers; utils.ts holds QueryKeys
.erb/                     webpack configs and build scripts
assets/                   icons and bundled ONNX models
release/app/              packaged app's package.json and native/external deps
```

Imports resolve from `src/` (`main/util`, `renderer/...`, `shared/constants`).

## Architecture

### IPC

`channelsSchema` in `src/shared/constants.ts` is the single source of truth: `get` is request/response, `on` is main-to-renderer events. The preload script and `registerMainHandlers` derive everything from it.

To add a request channel:

1. Add `name: {} as ChannelGetter<Return, [args]>` to `channelsSchema.get`.
2. Assign `api.name = ...` in the relevant `Initialize*Api`.
3. Call `window.api.name(...)` in the renderer, normally inside a React Query hook.

For an event, add a `ChannelSub` to `channelsSchema.on`, emit it with `apiCallbacks.name(...)`, and subscribe with `window.apiCallbacks.name(fn)`, which returns an unsubscribe function. Don't edit `preload.ts` or call `ipcMain.handle` for either case.

### Two API lifetimes

- **Global** handlers are registered once in `main.ts` (settings, tasks, window, metadata, updates).
- **Project** handlers are registered in `LoadDatabaseExact` (`database-api.ts`): file system, file info, accounts, bundles, search, duplicates. They are removed on the database's `close` event and registered again when the project changes or the page reloads. Anything started here (watchers, listeners) must be cleaned up on `close`.

Order matters inside the init functions. For example, search registers its indexers on `fileIndexRegistry`, so it must run before `reIndexTask`.

### Data on disk

Data lives beside the user's assets in readable formats, by design:

| What                                                        | Where                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------------ |
| Asset metadata (tags, description, embeddings, audio peaks) | `<file>.<ext>.dam` (JSON)                                    |
| Folder bundle                                               | `<folder>/bundle.json`, optional `Preview.*` and `Readme.md` |
| Zip bundle                                                  | `<name>.zip.bundle.json` next to the zip                     |
| Virtual bundles (no local files)                            | `bundles` collection in `<project>/dam-database.db` (LokiJS) |
| Collections of files                                        | `assetCollections` collection in `dam-database.db`           |
| Thumbnails, search and sound index, hashes of duplicates    | `<project>/.cache/`                                          |
| Copies of what migrations changed                           | `<project>/.dam-backup/<time>/**/*.bak`                      |
| Duplicate reports and removal logs (Markdown)               | `<project>/.dam-reports/`                                    |
| App settings                                                | electron-store, validated by `StoreSchemaZod`                |

- Read and write metadata through `getMetadata` / `operateOnMetadata`; `getMetaId` picks the right file. `getMetadata` returns `null` for damaged files, so never write its result back. The `operateOnMetadata` callback returns `true` to save. It throws when asked to create metadata for a folder that isn't a bundle yet.
- A bundle's `id` is its project-relative path, or a UUID for virtual bundles. Check `isVirtual` before treating an id as a path.

### Paths

- In main, use `FilePath` (`path` is project-relative, `absolute` is joined). IPC passes project-relative paths; `normalize` incoming ones and wrap them with `FilePath.fromStore`.
- Main uses Node's `path` (backslashes on Windows). The renderer uses `pathe` (forward slashes); normalize before building query keys or URLs.
- Zip entries are addressed as `<zip path>/<entry>` and don't exist on disk, so `stat` fails. Use `getZipParentFs` and convert entry names with `ensureForwardPath`.
- The renderer loads files with `app://<path>` (supports range requests) and thumbnails with `thumb://<path>?maxSize=`.

### Search and AI

- Files go through `fileIndexRegistry`: `registerPre` handlers run first (hashing), then `register` handlers (embedding and indexing). `registerPost` handlers run when all of it succeeded. The Orama index is gzipped to `.cache/searchIndex-v<indexVersion>.json` after it was built, with a signature for each asset and virtual bundle (size and time of its metadata file, and of its bundle's). Opening a project loads it and updates only entries whose signature differs, as the app itself writes metadata all the time; it's only built again if most changed. Signatures are taken before indexing, so changes made meanwhile are updated the next time. Anything else that entries are built from must be part of them. Re-indexing manually ignores the saved one.
- Text embeddings use `Xenova/gte-small`, 384 dimensions. Changing the model means updating `vector[384]` in `Orama.ts`. Stored embeddings carry the model name and a description hash, and are regenerated when either differs.
- The image and audio classifiers are bundled in `assets/models`; `gte-small` is not, and is cached under Electron's `appData`.
- Ollama is optional; host and model are settings.
- Transformers.js doesn't resample raw samples. Decode audio with `decodeAudioFile`, then `mixToMono` and `resample` to the model's rate. Never call `audio-decode` directly: its decoders are shared and it needs a `node-wav` workaround.
- Bump `indexVersion` in `Orama.ts` when the schema or the indexed fields change, otherwise cached indexes hide it. `keywords` holds the path split into words, because the tokenizer keeps `_` and `-` together.

### Sound search

- CLAP embeds audio and text into the same space. `sound-api.ts` runs the indexing task and reports status, `sound-index.ts` stores vectors in `.cache/soundIndex.bin`, `sound-model.ts` downloads the pinned model to `<userData>/models` and talks to `sound-worker.ts`.
- Nothing is downloaded or indexed until the user starts it. Cancelling, from any place, sets `soundSearch` to `paused` and it stays stopped until they continue. Closing the project or app doesn't.
- Copies of a sound in other formats share one vector through `getAlternatesKey`. Changing that key, the model or the padding requires bumping `VERSION` in `sound-index.ts`.
- The model only tells how well given words fit a sound. `sound-labels.ts` gives it those of `sound-vocabulary.ts` (the Universal Category System in `assets/ucs.json`, which is public domain, and AudioSet) to describe what it hears, and for tags also the words in names and descriptions (`sound-tags.ts`). Nothing is hand-picked; keep it that way. UCS words in a file name need little support from the sound, unless they are in many names of the library. Search compares sounds with the query itself and only uses the average of these words (`getCenter`), which it takes off the query so that sounds that fit any word don't win.
- `sound-scoring.ts` holds the rules for the order, `similarity` is always the plain cosine. Similar sounds are the 200 closest vectors, ordered again by how close they are to everything and by `sound-traits.ts` (length, brightness, noisiness, tone). Tempo, key and loudness over time were tried on a real library and didn't help. Traits are optional in the index; sounds without them are measured by the indexing task without loading the model, but only when the user starts it, as it reads the whole library. Changing how they are measured requires measuring all again.
- `sound-results.ts` mixes sounds into the results of the search page. Generated tags are also stored in `generatedTags`, so that tagging again keeps the ones the user added.
- The worker exits on cancel and after being idle, to free its memory. Keep decoding and inference out of the main process.
- `src/main/preload.ts` is built separately for development. After adding IPC channels, run `npm run start:preload` before testing an unpackaged build, or the renderer won't see them.

### MCP server

- `api/mcp` serves agents over stateless Streamable HTTP on `127.0.0.1`. `mcp-api.ts` is global and follows the `mcpEnabled` / `mcpPort` settings; `mcp-project.ts` holds the open project, set in `LoadDatabaseExact` and cleared on `close`.
- `mcp-server.ts` implements the protocol by hand (tools only) and checks the token, `Host` and `Origin`. Keep those checks for anything added.
- Add tools in `mcp-tools.ts` with `defineTool`. They are read-only, take ids from the search index only (`requireEntry`), and throw `McpToolError` for messages meant for the agent. Keep results small; clients cap them.
- Collections are the one exception: their tools change the `assetCollections` table through the same store as the UI (`McpProject.collections`) and declare it with `changes`, which sets the tool's annotations. Nothing else may be written through MCP, and never the user's files.
- Present machine written metadata as unverified, and only call something measured if it comes from the file itself.
- When a tool or its results change, update `mcpInstructions` too: it's all agents know about how far to trust them.

### Tasks

Run long work with `addTask(label, (signal, progress) => ..., options)`. Honour the abort signal and report progress from 0 to 1, with an optional second argument saying what it is doing, such as the resources it uses. `blocking: true` replaces the UI with a progress screen, `silent: true` suppresses the toast.

### Renderer

- Server state lives in React Query; reuse `QueryKeys` from `renderer/scripts/utils.ts` and invalidate after mutations. UI state is in `useApp()` or local/session storage.
- UI is Blueprint v6 (`bp6-` classes). Forms use TanStack Form, long lists TanStack Virtual, the explorer tree Headless Tree. 3D preview uses threepipe, audio wavesurfer.js, video video.js.

## Library compatibility

**Changes must not break existing libraries.** Users' projects hold work that can't be regenerated (tags, descriptions, bundles), written by any earlier release. Opening one with new code must not lose, corrupt or hide that data.

This covers everything in "Data on disk", bundle ids, and the settings store.

- **Prefer changes that need no migration.** Add optional fields and treat missing ones as normal. Don't rename, remove, retype or change the meaning of a stored field, file name or id without a migration. Keep unknown fields when rewriting a file.
- **Caches are rebuilt, not migrated.** `.cache/` and derived metadata (embeddings, peaks) only need to be invalidated, e.g. by bumping `indexVersion`. Never treat user-entered or imported data as derived. A rebuild must stay usable on a library of tens of thousands of files.
- **Settings need defaults.** The whole store is parsed with `StoreSchemaZod` when read, so a new required key without a default, or a narrowed schema, breaks startup for existing users.
- **Otherwise write a migration**, shipped in the same change as the new format.

### Migrations

`src/main/storage` holds the migration system. It doesn't import Electron, so tests can use it directly. Pick by what changes:

| Change                                                     | How                                                                              |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Fields of `.dam` or bundle metadata, incl. virtual bundles | Append a step to `assetFormat` / `bundleFormat` in `formats.ts`                  |
| Database contents, moved or renamed files, several files   | `src/main/migrations/NN-name.ts` exporting `isNeeded` and `up`                   |
| Settings                                                   | Append a step to `settingsFormat`                                                |
| Caches                                                     | Bump their version (`indexVersion` in `Orama.ts`, `VERSION` in `sound-index.ts`) |

- Files carry their own version in `formatVersion`, as they get copied between projects. None means the first format. They're upgraded in memory when read and saved with the next write, so opening a project doesn't rewrite it. Steps get one object, must be pure and keep unknown fields.
- Project migrations run when a project is opened. The ids of applied ones are in the `migrations` collection, saved after each one. `database.name` says nothing about what ran: older versions set it without migrating. The database isn't saved if a migration throws, and is backed up to `.dam-backup` if `isNeeded`.
- Projects and files of newer versions are never written. A project that can't be migrated isn't opened, and the user is told why.
- Read and write stored JSON only through `getMetadata` / `operateOnMetadata` / `writeMetadata` (or `readStoredFile` / `writeStoredFile`). They write atomically and throw `StoredFileError` instead of overwriting damaged or newer files. Wrap each file in `skipUnwritable` in bulk operations.

A migration must:

- Be safe to run twice and to resume after a crash or cancel part way. Await every write.
- Call `context.backup` before changing a file. On unreadable data, leave the file untouched, log it and continue.
- Never replace newer data with older data. Fill in what's missing, and keep what can't be migrated.
- Cover every place the data lives: files, folders, zip and virtual bundles.
- Report progress, honour the signal, and throw if it can't finish.
- Never be edited, renamed or removed once released; add a new one instead.

Each migration needs a test in `migrations.spec.ts`, run through the real project load, that starts from a project in the old format in a temporary folder. Check the migrated data, that unrelated data is unchanged, that a second run changes nothing, and that interrupted and corrupt input is handled. Keep the tests of old formats. For format changes that don't need a migration, test that old data still loads.

Also try it on a copy of a real library, never on the original. A change to stored data isn't done until these pass; say so if one couldn't be run.

## Common changes

- **New setting:** add an entry to `Options` in `constants.ts`. The store schema and validators derive from it; read it in main with `getSetting(store, key)`. `localType` settings live in the renderer's storage instead.
- **New file format:** add it to the format enum in `constants.ts`, then check the renderer's `loader.tsx`, `FileInfoPanel` and icon maps, and for 3D the threepipe loader.
- **New bundle importer:** add to `LoginProvider`, implement `BundleImporter` in `api/bundles/`, register it in `accounts.ts`, and add `ProviderIcons` and `ProviderNames` entries. Providers with `getDownload` also go in `downloadableProviders`. Re-importing must not overwrite what users can edit, only fill in what's missing; `createOwnedAssetsWriter` does that.
- **New migration:** see "Migrations" under "Library compatibility". It needs a test.

## Gotchas

- The file watcher skips `.cache`, `.dam-backup`, `.dam-reports` and the temporary files of atomic writes (`isTempFile`). Write many files there first and move them into the project in one step, as each file that arrives is an event. It is one native recursive `fs.watch`, so it starts at once and folders in it can be moved. Native events don't say what happened: a path that appears is reported as added (also when a file is replaced by renaming another over it, as metadata is written), and a removed folder is reported without what it held. Metadata files that appear are passed on as changes.
- Walks over the whole project are slow on large libraries and share Node's 4 file system threads with everything else. Wrap their file system calls in `walkLimit`, pass `{ stats: false, archives: false }` to `forAllAssets*` when sizes, dates or what is inside zip files aren't needed (the indexers get nodes like that), and use `node.hasMetadata`, which the walk knows from the folder's listing, instead of looking for metadata files. The home page's asset stats are kept until a file changes.
- Electron reads any path with `.asar` in it as an archive, and fails on the user's own `.asar` files, sometimes where nothing can catch it. The file watcher imports `original-fs`, and processes that write the user's files set `process.noAsar`. Tests fail on uncaught errors in the main process.
- Each chunk of a stream in the main process waits for Electron's event loop, so read big files in large chunks or in another process.
- itch.io signs in with an API key the user creates, kept encrypted in `itchApiKey`. Its OAuth scopes don't include reading the contents of collections. It sends empty lists as `{}`.
- Unity's and Fab's endpoints are undocumented. Unity rejects a whole query over one unknown field, so optional ones go in `TAG_FIELDS`, which falls back to fewer. Don't add downloads from the Asset Store: its terms forbid automated access. `unity-package.ts` unpacks what Unity itself has downloaded; "Download with Unity" only opens the store's `com.unity3d.kharma:` link and waits for Unity's file. After unpacking, Unity's copy may only be moved to the Recycle Bin (`unityRemoveDownloads`), never deleted or changed, and nothing outside Unity's download folders. Those are the one set in Unity's preferences (`AssetStoreCacheRootPath` in its registry key on Windows) and the default one. Names in packages are untrusted.
- Import Zod from `zod/v3`, not `zod`.
- Packages listed in `release/app/package.json` are webpack externals (sharp, transformers, audio-decode, puppeteer-extra, 7z-wasm). Native or unbundlable deps go there, and also in the root `package.json` for types; everything else goes only in the root one.
- `audio-decode` is loaded through `eval("import(...)")` on purpose, as a workaround for CommonJS output.
- Main code uses `electron-log/main` and the renderer `electron-log/renderer`; avoid `console`.
- `ignoredFilesMatch` / `supportedFilesMatch` decide what counts as an asset. Use them in any new traversal.

## Documentation

Update the docs in the same commit as the change they describe, and check claims against the code before writing them.

- `README.md`: what users can see or do, such as features, formats, settings, MCP tools, importers and downloads.
- `CLAUDE.md`: what someone changing the code must know, such as layout, formats, invariants and gotchas. Not what reading the code tells anyway.
- `CONTRIBUTING.md`: setup, tests and conventions.
- Don't edit `CHANGELOG.md`, it's generated from commit messages.

## Git and releases

- Use Conventional Commits (see `CONTRIBUTING.md`). The Test workflow runs only when the head commit message starts with `fix` or `feat`.
- `npm run version` runs standard-version: it updates `CHANGELOG.md`, bumps `release/app/package.json` (the app version lives there; the root has none) and creates a signed tag. Pushing a `v*.*.*` tag builds and publishes the release. Don't version, tag or publish unless asked.
