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

Tests are in `src/__tests__/tests`. They launch `release/app/dist/main/main.js` with `DAM_PROJECT_DIR=src/__tests__/assets` and call IPC handlers directly through `ipcMainApiInvokeHandler`; there are no UI tests. `mcp.spec.ts` builds its own temporary project and talks to the MCP server over HTTP. The fixture `dam-database.db` is tracked and gets autosaved by the app, so check `git status` after a run. Tests assert exact counts (e.g. 2 bundles), so fixture changes can break them.

### Environment variables

- `DAM_PROJECT_DIR`: overrides the stored project directory. Always go through `getProjectDir(store)` so it is respected.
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
    util.ts               FilePath, getProjectDir, ignore/support matchers, async helpers
    api/                  feature modules, each exporting Initialize*Api
      types.d.ts          global ambient types (FileTreeNode, BundleInfo, Task, ...)
      file-system-api.ts  traversal, metadata files, zip entries, chokidar watcher, index registry
      bundles-api.ts      bundle CRUD, download, export, home page stats
      bundles/            bundle importers (Humble Bundle)
      file-info-api.ts    details for a single file
      database-api.ts     per-project LokiJS load, migrations, project API setup
      callbacks.ts        reacts to file events and keeps the search index in sync
      protocols.ts        app:// and thumb:// protocols
      cache/              LRU thumbnail cache
      search/             Orama index, embeddings, search IPC (file is spelled serach-api.ts)
      mcp/                  local MCP server: HTTP protocol, tools, open project state
      generate-metadata-api.ts  tags/descriptions through transformers.js or Ollama
      import-metadata-api.ts    metadata scraped from URLs (puppeteer, cheerio, Ollama)
    managers/task-manager.ts    task queue with progress and cancellation
    migrations/           Umzug migrations, discovered with require.context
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
- **Project** handlers are registered in `LoadDatabaseExact` (`database-api.ts`): file system, file info, accounts, bundles, search. They are removed on the database's `close` event and registered again when the project changes or the page reloads. Anything started here (watchers, listeners) must be cleaned up on `close`.

Order matters inside the init functions. For example, search registers its indexers on `fileIndexRegistry`, so it must run before `reIndexTask`.

### Data on disk

Data lives beside the user's assets in readable formats, by design:

| What                                                        | Where                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------------ |
| Asset metadata (tags, description, embeddings, audio peaks) | `<file>.<ext>.dam` (JSON)                                    |
| Folder bundle                                               | `<folder>/bundle.json`, optional `Preview.*` and `Readme.md` |
| Zip bundle                                                  | `<name>.zip.bundle.json` next to the zip                     |
| Virtual bundles (no local files)                            | `bundles` collection in `<project>/dam-database.db` (LokiJS) |
| Thumbnails, search index and sound index                    | `<project>/.cache/`                                          |
| App settings                                                | electron-store, validated by `StoreSchemaZod`                |

- Read and write metadata through `getMetadata` / `operateOnMetadata`; `getMetaId` picks the right file. The `operateOnMetadata` callback returns `true` to save. It throws when asked to create metadata for a folder that isn't a bundle yet.
- A bundle's `id` is its project-relative path, or a UUID for virtual bundles. Check `isVirtual` before treating an id as a path.

### Paths

- In main, use `FilePath` (`path` is project-relative, `absolute` is joined). IPC passes project-relative paths; `normalize` incoming ones and wrap them with `FilePath.fromStore`.
- Main uses Node's `path` (backslashes on Windows). The renderer uses `pathe` (forward slashes); normalize before building query keys or URLs.
- Zip entries are addressed as `<zip path>/<entry>` and don't exist on disk, so `stat` fails. Use `getZipParentFs` and convert entry names with `ensureForwardPath`.
- The renderer loads files with `app://<path>` (supports range requests) and thumbnails with `thumb://<path>?maxSize=`.

### Search and AI

- Files go through `fileIndexRegistry`: `registerPre` handlers run first (hashing), then `register` handlers (embedding and indexing). The Orama index is gzipped to `.cache/searchIndex<hash>.json` and reused when the metadata hash matches.
- Text embeddings use `Xenova/gte-small`, 384 dimensions. Changing the model means updating `vector[384]` in `Orama.ts`. Stored embeddings carry the model name and a description hash, and are regenerated when either differs.
- The image and audio classifiers are bundled in `assets/models`; `gte-small` is not, and is cached under Electron's `appData`.
- Ollama is optional; host and model are settings.

- Transformers.js doesn't resample raw samples. Decode audio with `decodeAudioFile`, then `mixToMono` and `resample` to the model's rate. Never call `audio-decode` directly: its decoders are shared and it needs a `node-wav` workaround.
- Bump `indexVersion` in `Orama.ts` when the schema or the indexed fields change, otherwise cached indexes hide it. `keywords` holds the path split into words, because the tokenizer keeps `_` and `-` together.

### Sound search

- CLAP embeds audio and text into the same space. `sound-api.ts` runs the indexing task and reports status, `sound-index.ts` stores vectors in `.cache/soundIndex.bin`, `sound-model.ts` downloads the pinned model to `<userData>/models` and talks to `sound-worker.ts`.
- Nothing is downloaded or indexed until the user starts it. Cancelling, from any place, sets `soundSearch` to `paused` and it stays stopped until they continue. Closing the project or app doesn't.
- Copies of a sound in other formats share one vector through `getAlternatesKey`. Changing that key, the model or the padding requires bumping `VERSION` in `sound-index.ts`.
- The worker exits on cancel and after being idle, to free its memory. Keep decoding and inference out of the main process.
- `src/main/preload.ts` is built separately for development. After adding IPC channels, run `npm run start:preload` before testing an unpackaged build, or the renderer won't see them.

### MCP server

- `api/mcp` serves agents over stateless Streamable HTTP on `127.0.0.1`. `mcp-api.ts` is global and follows the `mcpEnabled` / `mcpPort` settings; `mcp-project.ts` holds the open project, set in `LoadDatabaseExact` and cleared on `close`.
- `mcp-server.ts` implements the protocol by hand (tools only) and checks the token, `Host` and `Origin`. Keep those checks for anything added.
- Add tools in `mcp-tools.ts` with `defineTool`. They are read-only, take ids from the search index only (`requireEntry`), and throw `McpToolError` for messages meant for the agent. Keep results small; clients cap them.
- Present machine written metadata as unverified, and only call something measured if it comes from the file itself.

### Tasks

Run long work with `addTask(label, (signal, progress) => ..., options)`. Honour the abort signal and report progress from 0 to 1. `blocking: true` replaces the UI with a progress screen, `silent: true` suppresses the toast.

### Renderer

- Server state lives in React Query; reuse `QueryKeys` from `renderer/scripts/utils.ts` and invalidate after mutations. UI state is in `useApp()` or local/session storage.
- UI is Blueprint v6 (`bp6-` classes). Forms use TanStack Form, long lists TanStack Virtual, the explorer tree Headless Tree. 3D preview uses threepipe, audio wavesurfer.js, video video.js.

## Common changes

- **New setting:** add an entry to `Options` in `constants.ts`. The store schema and validators derive from it; read it in main with `getSetting(store, key)`. `localType` settings live in the renderer's storage instead.
- **New file format:** add it to the format enum in `constants.ts`, then check the renderer's `loader.tsx`, `FileInfoPanel` and icon maps, and for 3D the threepipe loader.
- **New bundle importer:** add to `LoginProvider`, implement `BundleImporter` in `api/bundles/`, register it in `accounts.ts`, and add a `ProviderIcons` entry.
- **New migration:** add `NN-name.ts` in `src/main/migrations` exporting `since` (semver range) and `up`.

## Gotchas

- Import Zod from `zod/v3`, not `zod`.
- Packages listed in `release/app/package.json` are webpack externals (sharp, transformers, audio-decode, puppeteer-extra). Native or unbundlable deps go there; everything else goes in the root `package.json`.
- `audio-decode` is loaded through `eval("import(...)")` on purpose, as a workaround for CommonJS output.
- Main code uses `electron-log/main` and the renderer `electron-log/renderer`; avoid `console`.
- `ignoredFilesMatch` / `supportedFilesMatch` decide what counts as an asset. Use them in any new traversal.

## Git and releases

- Use Conventional Commits (see `CONTRIBUTING.md`). The Test workflow runs only when the head commit message starts with `fix` or `feat`.
- `npm run version` runs standard-version: it updates `CHANGELOG.md`, bumps `release/app/package.json` (the app version lives there; the root has none) and creates a signed tag. Pushing a `v*.*.*` tag builds and publishes the release. Don't version, tag or publish unless asked.
