/* eslint global-require: off, no-console: off, promise/always-return: off */
/**
 * This module executes inside of electron's main process. You can start
 * electron renderer process from here and communicate with the other processes
 * through IPC.
 *
 * When running `npm run build` or `npm run build:main`, this file is compiled to
 * `./src/main.js` using webpack. This gives us some performance wins.
 */
// Initialize TaskManager
import path from 'path';
import { app, BrowserWindow, Menu, shell } from 'electron';
import electronDebug from 'electron-debug';
import { installExtension, REACT_DEVELOPER_TOOLS } from 'electron-extension-installer';
import log from 'electron-log/main';
import Store from 'electron-store';
import 'source-map-support/register';
import {
  StoreSchema,
  MainIpcCallbacks,
  MainIpcGetter,
  StoreSchemaZod,
  channelsSchema,
} from '../shared/constants';
import InitializeCallbacks from './api/callbacks';
import { LoadDatabase } from './api/database-api';
import InitializeGenerateMetadataApi from './api/generate-metadata-api';
import InitializeImportMetadataApi from './api/import-metadata-api';
import InitializeMcpApi from './api/mcp/mcp-api';
import InstallProjectDirectoryApi from './api/project-api';
import InitializeProtocols, { RegisterProtocols } from './api/protocols';
import { initialize as InitializeEmbeddings } from './api/search/EmbeddingsService';
import { InitializeGlobalSearchApi } from './api/search/serach-api';
import InitializeSettingsApi from './api/settings';
import InitializeTransformersApi from './api/transformers-api';
import InstallUpdateChecks from './api/updates';
import InitializeWindowApi from './api/window-api';
import { InitializeTasks, InitializeTasksApi } from './managers/task-manager';
import { settingsFormat } from './storage/formats';
import { migrateSettings } from './storage/settings-migrations';
import { getAssetPath, registerMainHandlers, resolveHtmlPath } from './util';

log.initialize({ preload: true });
log.transports.file.level = 'info';

let mainWindow: BrowserWindow | null = null;

const isDebug = process.env.NODE_ENV === 'development' || process.env.DEBUG_PROD === 'true';
if (isDebug) {
  electronDebug();
}

const createWindow = async (store: Store<StoreSchema>) => {
  const windowSize = store.get('windowSize', { width: 1024, height: 728 });
  const position = store.get('windowPosition', { x: undefined, y: undefined });
  log.log('Electron runtime versions:', process.versions);

  const window = new BrowserWindow({
    show: false,
    width: windowSize.width,
    height: windowSize.height,
    x: position.x,
    y: position.y,
    icon: getAssetPath('icon.png'),
    webPreferences: {
      // sandbox: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      nodeIntegration: false,
      preload: app.isPackaged
        ? path.join(__dirname, 'preload.js')
        : path.join(__dirname, '../../../../.erb/dll/preload.js'),
    },
    // Remove the window frame from windows applications
    frame: false,
    // Hide the titlebar from MacOS applications while keeping the stop lights
    titleBarStyle: 'hidden',
  });

  window.loadURL(resolveHtmlPath('index.html'));
  window.on('moved', () => {
    const [x, y] = window!.getPosition();
    store.set('windowPosition', { x, y });
  });

  window.on('resized', () => {
    const size = window!.getSize();
    const [width, height] = size;
    store.set('windowSize', { width, height });
  });

  window.on('ready-to-show', () => {
    if (!mainWindow) {
      throw new Error('"mainWindow" is not defined');
    }
    if (process.env.START_MINIMIZED) {
      mainWindow.minimize();
    } else {
      mainWindow.show();
    }
  });

  window.on('closed', () => {
    mainWindow = null;
    // Other windows, like those of stores, must not keep the app running without a way to see it
    if (process.platform !== 'darwin') app.quit();
  });

  Menu.setApplicationMenu(null);

  // Open urls in the user's browser
  window.webContents.setWindowOpenHandler((edata) => {
    shell.openExternal(edata.url);
    return { action: 'deny' };
  });

  return window;
};

app.on('window-all-closed', () => {
  // Respect the OSX convention of having the application in memory even
  // after all windows have been closed
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

RegisterProtocols();

function registerMainCallbacks(api: MainIpcCallbacks) {
  Object.keys(channelsSchema.on).forEach((channel) => {
    api[channel as keyof typeof channelsSchema.on] = (...args: unknown[]) => {
      mainWindow?.webContents?.send(channel, ...args);
    };
  });
}

app
  .whenReady()
  .then(async () => {
    // Initialization
    await migrateSettings(path.join(app.getPath('userData'), 'config.json'), settingsFormat);
    const store = new Store<StoreSchema>({
      deserialize: (s) => StoreSchemaZod.parse(JSON.parse(s)),
      defaults: StoreSchemaZod.parse({}),
    });
    const apiGetters = {} as MainIpcGetter;
    const apiCallbacks = {} as MainIpcCallbacks;
    registerMainCallbacks(apiCallbacks);

    // API Registration
    InitializeWindowApi(apiGetters);
    InitializeEmbeddings(store);
    InstallProjectDirectoryApi(apiGetters, store);
    InitializeImportMetadataApi(apiGetters, store);
    InitializeTasksApi(apiGetters, apiCallbacks);
    InitializeCallbacks(store, apiCallbacks);
    await InitializeGlobalSearchApi();
    InitializeTransformersApi();
    await InitializeGenerateMetadataApi(apiGetters, store);
    InitializeSettingsApi(apiGetters, store);
    InitializeMcpApi(apiGetters, store);
    InitializeProtocols(store);
    InstallUpdateChecks(apiGetters, apiCallbacks);

    // Register the API handlers
    registerMainHandlers(apiGetters);
    return { store, apiCallbacks };
  })
  .then(async (context) => {
    if (isDebug) {
      await installExtension(REACT_DEVELOPER_TOOLS, {
        loadExtensionOptions: {
          allowFileAccess: true,
        },
      });
    }

    if (process.env.DAM_PROJECT_DIR) {
      await LoadDatabase(context.apiCallbacks, context.store);
    }

    mainWindow = await createWindow(context.store);
    InitializeTasks(mainWindow);

    mainWindow.on('ready-to-show', async () => {
      if (!process.env.DAM_PROJECT_DIR) {
        const database = await LoadDatabase(context.apiCallbacks, context.store);
        // this is mainly for handling page reloads, dispose old database
        mainWindow!.once('ready-to-show', () => {
          database?.close();
        });
      }
      mainWindow!.webContents.send('app:ready');
    });

    app.on('activate', async () => {
      // On macOS it's common to re-create a window in the app when the
      // dock icon is clicked and there are no other windows open.
      if (mainWindow === null) {
        mainWindow = await createWindow(context.store);
        InitializeTasks(mainWindow);
      }
    });
  })
  .catch(log.log);
