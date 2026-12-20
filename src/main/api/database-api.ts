import { existsSync } from 'fs';
import path from 'path';
import { dialog } from 'electron';
import log from 'electron-log/main';
import Store from 'electron-store';
import Loki from 'lokijs';
import { addTask } from 'main/managers/task-manager';
import { bundleFormat } from 'main/storage/formats';
import { migrateProject } from 'main/storage/project-migrations';
import {
  MainIpcCallbacks,
  MainIpcGetter,
  searchIndexTask,
  StoreSchema,
} from '../../shared/constants';
import migrations from '../migrations/migrations';
import { appVersion, getProjectDir, registerMainHandlers, unregisterMainHandlers } from '../util';
import InitializeAccounts from './accounts';
import InitializeBundlesApi from './bundles-api';
import InitializeThumbnailCache from './cache/thumbnail-cache';
import { InitializeDatabaseCallbacks } from './callbacks';
import InitializeCollectionsApi from './collections-api';
import InitializeDuplicatesApi from './duplicates-api';
import InitializeFileInfoApi from './file-info-api';
import InitializeFileSystemApi from './file-system-api';
import { openMcpProject } from './mcp/mcp-project';
import { projectEvents } from './project-api';
import { InitializeSearchApi } from './search/serach-api';
import { InitializeSoundApi } from './search/sound-api';

async function runMigrations(database: Loki, projectDir: string) {
  await addTask(
    'Updating Project',
    (signal, progress) =>
      migrateProject({
        db: database,
        projectDir,
        migrations,
        bundleFormat,
        signal,
        progress,
        log: (message, ...details) => log.log(message, ...details),
      }),
    { blocking: true, silent: true, icon: 'git-merge' },
  );
}

function LoadDatabaseExact(
  apiCallbacks: MainIpcCallbacks,
  store: Store<StoreSchema>,
  directory: string,
): Promise<Loki> {
  const database: Loki = new Loki(path.join(directory, 'dam-database.db'), {
    // Enabled once the project is migrated, so that a failed migration is never saved
    autosave: false,
    serializationMethod: 'pretty',
    persistenceMethod: 'fs',
    autosaveInterval: 4000,
  });

  projectEvents.once('projectChange', () => {
    database.close();
  });

  return new Promise((resolve, reject) => {
    database.loadDatabase(undefined, async (error) => {
      if (error) {
        reject(error);
        return;
      }

      try {
        await runMigrations(database, directory);
      } catch (migrationError) {
        database.close();
        reject(migrationError);
        return;
      }
      database.autosaveEnable(undefined, () => {
        log.log('autosaved db');
      });

      const api = {} as MainIpcGetter;
      // Not saved by itself, this only says which version had the project open last
      database.name = appVersion;
      const databaseAbortController = new AbortController();
      const mcp = openMcpProject(directory);
      let startSounds: (() => Promise<void>) | undefined;
      let fileSystemApi: ReturnType<typeof InitializeFileSystemApi>;
      // Only one at a time, as they all fill the same index
      let indexTask: Promise<void> | undefined;
      const reIndexTask = (force: boolean) => {
        indexTask ??= addTask(
          searchIndexTask,
          async (manualAbort, progress) => {
            mcp.project.indexing = true;
            try {
              await fileSystemApi.fileIndexRegistry.index(
                databaseAbortController.signal,
                progress,
                force,
              );
            } finally {
              mcp.project.indexing = false;
            }
          },
          { blocking: false, icon: 'search-text', signal: databaseAbortController.signal },
        ).finally(() => {
          indexTask = undefined;
        });
        return indexTask;
      };

      await addTask(
        'Initializing',
        async () => {
          fileSystemApi = InitializeFileSystemApi(api, apiCallbacks, store, database);
          InitializeThumbnailCache(api, store);
          InitializeFileInfoApi(api, store, database);
          const importers = InitializeAccounts(store, database, api);
          InitializeBundlesApi(importers, api, store, database);
          InitializeSearchApi(api, store, database, fileSystemApi.fileIndexRegistry);
          InitializeDuplicatesApi(api, store);
          mcp.project.collections = InitializeCollectionsApi(
            api,
            apiCallbacks,
            database,
            directory,
          );

          const soundApi = InitializeSoundApi(api, store, directory);
          startSounds = soundApi.startAutomatically;
          InitializeDatabaseCallbacks(store, database);
          api.reIndexFiles = () => reIndexTask(true);
          registerMainHandlers(api);

          database.on('close', () => {
            mcp.close();
            fileSystemApi.cleanup();
            soundApi.cleanup();
            unregisterMainHandlers(api);
            databaseAbortController.abort('Database Closed');
          });
        },
        { blocking: true, silent: true, signal: databaseAbortController.signal },
      );

      // Sounds are looked up in the search index
      reIndexTask(false)
        .then(() => startSounds?.())
        .catch((e) => log.error(e));
      resolve(database);
    });
  });
}

/** Opens a project, or tells the user why it can't be and leaves it as it is */
export async function OpenProject(
  apiCallbacks: MainIpcCallbacks,
  store: Store<StoreSchema>,
  directory: string,
): Promise<Loki | undefined> {
  try {
    return await LoadDatabaseExact(apiCallbacks, store, directory);
  } catch (error) {
    log.error(`Could not open project ${directory}`, error);
    // Not awaited, the window has to open for the user to be able to choose another project
    dialog
      .showMessageBox({
        type: 'error',
        title: 'Could Not Open Project',
        message: `Could not open ${directory}`,
        detail: error instanceof Error ? error.message : String(error),
      })
      .catch((e) => log.error(e));
    return undefined;
  }
}

export async function LoadDatabase(
  apiCallbacks: MainIpcCallbacks,
  store: Store<StoreSchema>,
): Promise<Loki | undefined> {
  const projectDir = getProjectDir(store);
  if (projectDir) {
    if (existsSync(projectDir)) {
      return OpenProject(apiCallbacks, store, projectDir);
    }

    log.error(`Project at ${projectDir} did not exist`);
  }
  return undefined;
}
