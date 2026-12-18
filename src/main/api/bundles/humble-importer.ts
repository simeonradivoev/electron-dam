/* eslint-disable no-await-in-loop */
import { posix } from 'path';
import { uuid } from '@tanstack/react-form';
import { BrowserWindow, session } from 'electron';
import ElectronStore from 'electron-store';
import { foreachAsync } from 'main/util';
import { HUMBLE_PARTITION, LoginProvider, StoreSchema } from 'shared/constants';
import { getBundles } from '../bundles-api';

interface HumbleBundleData {
  subproducts?: {
    human_name: string;
    url?: string;
    downloads: {
      platform: 'ebook' | 'windows' | 'other' | 'audio' | 'image';
      download_struct: {
        url: {
          web?: string;
        };
      }[];
    }[];
    icon?: string;
  }[];
  gamekey: string;
  created: Date;
  product: { category: 'bundle' | 'subscriptionplan' | 'subscriptioncontent'; human_name: string };
}

/**
 * Humble Bundle is read through its website, in a window that isn't shown. It must always be closed,
 * as the app doesn't quit while there are windows left, not even hidden ones.
 */
async function withHiddenWindow<T>(action: (window: BrowserWindow) => Promise<T>): Promise<T> {
  const window = new BrowserWindow({
    width: 1000,
    height: 800,
    show: false,
    webPreferences: {
      javascript: true,
      contextIsolation: true,
      partition: HUMBLE_PARTITION,
    },
  });
  try {
    return await action(window);
  } finally {
    if (!window.isDestroyed()) window.destroy();
  }
}

/** Keys of the orders in the user's library, or nothing when they aren't signed in */
async function loadGameKeys(window: BrowserWindow): Promise<string[] | false> {
  // Block external JS files
  window.webContents.session.webRequest.onBeforeRequest(
    { urls: ['*://*/*.js'] }, // valid URL pattern
    (details, callback) => {
      callback({ cancel: true });
    },
  );
  await window.loadURL('https://www.humblebundle.com/home/library');
  return window.webContents.executeJavaScript(`
    (() => {
      const el = document.querySelector('#user-home-json-data');
      if (!el) return false;

      try {
        return JSON.parse(el.textContent).gamekeys;
      } catch {
        return false;
      }
    })();
  `);
}

export default function InstallHumbleImporter(store: ElectronStore<StoreSchema>, db: Loki) {
  const virtualBundles = db.getCollection<VirtualBundle>('bundles');
  return {
    import: (abort, progress) =>
      withHiddenWindow(async (mainWindow) => {
        const gameKeys = await loadGameKeys(mainWindow);
        if (!gameKeys) {
          return;
        }

        const allBundles = await getBundles(store);

        const perPage = 5;
        for (let i = 0; i < gameKeys.length; i += perPage) {
          const batch = gameKeys.slice(i, i + perPage);
          const params = batch.map((k) => `gamekeys=${encodeURIComponent(k)}`).join('&');
          if (abort?.aborted) {
            break;
          }

          await mainWindow.loadURL(
            `https://www.humblebundle.com/api/v1/orders?all_tpkds=true&${params}`,
          );
          const data = await mainWindow.webContents.executeJavaScript(`
        (() => {
          const pre = document.querySelector('pre');
          if (!pre) throw new Error('No JSON found');
          return pre.innerText;
        })()
      `);

          const jsonData: Record<string, HumbleBundleData> = JSON.parse(data);
          await foreachAsync(
            Object.keys(jsonData),
            async (key) => {
              const order = jsonData[key];
              if (order.product.category !== 'bundle' || !order.subproducts) {
                return;
              }

              await foreachAsync(
                order.subproducts.filter((p) =>
                  p.downloads.some(
                    (d) =>
                      d.platform === 'audio' ||
                      d.platform === 'other' ||
                      d.platform === 'windows' ||
                      d.platform === 'image',
                  ),
                ),
                async (product) => {
                  const existingLocalBundle = allBundles.find(
                    (b) => b.name === product.human_name || b.bundle.sourceUrl === product.url,
                  );

                  if (existingLocalBundle) {
                    return;
                  }

                  const existingBundle = virtualBundles.findOne({
                    $or: [{ name: product.human_name }, { sourceUrl: product.url }],
                  });

                  if (existingBundle) {
                    existingBundle.sourceId = order.gamekey;
                    existingBundle.previewUrl ??= product.icon;
                    existingBundle.sourceType = LoginProvider.Humble;
                    existingBundle.sourceUrl = product.url;
                    virtualBundles.update(existingBundle);
                  } else {
                    const newBundle: VirtualBundle = {
                      sourceUrl: product.url,
                      name: product.human_name,
                      id: uuid(),
                      date: order.created,
                      sourceId: order.gamekey,
                      previewUrl: product.icon,
                      sourceType: LoginProvider.Humble,
                    };
                    virtualBundles.insertOne(newBundle);
                  }
                },
                abort,
              );
            },
            abort,
          );

          progress?.(i / gameKeys.length);
        }
      }),
    isLoggedIn: () => withHiddenWindow(async (window) => !!(await loadGameKeys(window))),
    login: async () => {
      const loginWindow = new BrowserWindow({
        width: 1000,
        height: 800,
        webPreferences: {
          contextIsolation: true,
          partition: HUMBLE_PARTITION,
        },
      });

      await loginWindow.loadURL('https://www.humblebundle.com/login?goto=%2Fhome%2Flibrary');

      await new Promise((resolve, reject) => {
        let completed = false;

        // User manually closed window
        loginWindow.on('closed', () => {
          if (!completed) {
            reject(new Error('Cancel'));
          }
        });

        loginWindow.webContents.on('did-navigate', (_, url) => {
          if (url.includes('/home/library')) {
            // Logged in
            completed = true;
            loginWindow.close();
            resolve(true);
          }
        });
      });
    },
    logout: () => session.fromPartition(HUMBLE_PARTITION).clearStorageData(),
    getDownload: async (bundle: VirtualBundle) => {
      if (!bundle.sourceId) {
        throw new Error(`Bundle ${bundle.name} has no source ID`);
      }

      const { sourceId } = bundle;
      const data = await withHiddenWindow(async (window) => {
        await window.loadURL(
          `https://www.humblebundle.com/api/v1/orders?all_tpkds=true&gamekeys=${encodeURIComponent(sourceId)}`,
        );
        return window.webContents.executeJavaScript(`
          (() => {
            const pre = document.querySelector('pre');
            if (!pre) throw new Error('No JSON found');
            return pre.innerText;
          })()
        `);
      });

      const jsonData: Record<string, HumbleBundleData> = JSON.parse(data);
      const product = jsonData[bundle.sourceId];
      if (product) {
        const subProduct = product.subproducts?.find((p) => p.url === bundle.sourceUrl);
        if (subProduct) {
          const validDownload = subProduct.downloads.find((d) =>
            d.download_struct?.some((s) => s.url?.web),
          );
          if (validDownload) {
            const url = validDownload.download_struct.find((d) => d.url.web)!.url.web!;
            return { url, fileName: posix.basename(new URL(url).pathname) };
          }

          throw new Error(
            `Could not find valid download in sub product ${subProduct.human_name} for bundle ${bundle.name}`,
          );
        } else {
          throw new Error(
            `No sub product int ${product.product.human_name} that matches the bundle ${bundle.name}`,
          );
        }
      } else {
        throw new Error(`Could not retrieve bundle ${bundle.name} from humble`);
      }
    },
  } satisfies BundleImporter;
}
