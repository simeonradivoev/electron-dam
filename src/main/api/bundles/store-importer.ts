import { BrowserWindow, session } from 'electron';
import log from 'electron-log/main';
import { LoginProvider } from 'shared/constants';
import { v4 } from 'uuid';

/** The store answered, but not with the data we asked for. Most often the session has expired. */
export class StoreError extends Error {}

export interface OwnedAsset {
  sourceId: string;
  sourceUrl: string;
  name: string;
  date: Date;
  previewUrl?: string;
  description?: string;
  tags?: string[];
}

export function parseDate(value: string | undefined): Date {
  const date = new Date(value ?? NaN);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

/**
 * Requests JSON with the cookies the user got by signing in to the store in the login window.
 */
export async function fetchStoreJson<T>(
  partition: string,
  storeName: string,
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await session
    .fromPartition(partition)
    .fetch(url, { ...init, credentials: 'include' });

  // Stores answer with a login or challenge page instead of JSON when there is no valid session
  const isJson = response.headers.get('content-type')?.includes('json');
  if (response.status === 401 || response.status === 403 || (response.ok && !isJson)) {
    throw new StoreError(`Not signed in to ${storeName}. Sign in from Settings > Accounts.`);
  }
  if (!response.ok) {
    throw new Error(`${storeName} request failed with status ${response.status}`);
  }
  return response.json() as Promise<T>;
}

/** Shows the store's own login page and resolves once the store recognizes the session. */
export async function loginToStore(
  partition: string,
  url: string,
  isLoggedIn: () => Promise<boolean>,
): Promise<void> {
  const { hostname } = new URL(url);
  const loginWindow = new BrowserWindow({
    width: 1000,
    height: 800,
    webPreferences: { contextIsolation: true, partition },
  });

  await new Promise<void>((resolve, reject) => {
    let completed = false;

    const check = async () => {
      // Sign in happens on another domain, so there is nothing to check until we are back
      if (completed || loginWindow.isDestroyed()) return;
      const current = loginWindow.webContents.getURL();
      if (!URL.canParse(current) || new URL(current).hostname !== hostname) return;

      const loggedIn = await isLoggedIn().catch((error) => {
        log.error('Failed to check store login', error);
        return false;
      });
      if (loggedIn && !completed) {
        completed = true;
        resolve();
        if (!loginWindow.isDestroyed()) loginWindow.close();
      }
    };

    loginWindow.on('closed', () => {
      if (!completed) {
        completed = true;
        reject(new Error('Cancel'));
      }
    });
    loginWindow.webContents.on('did-finish-load', check);
    loginWindow.webContents.on('did-navigate-in-page', check);
    // Rejects when the page redirects while loading, which login pages do all the time
    loginWindow.loadURL(url).catch((error) => log.warn('Store login page', error));
  });
}

/**
 * Adds owned assets as virtual bundles. Bundles that already point to the same store page are
 * linked instead of duplicated, and never lose values the user could have edited.
 * @param getUrlKey Extracts the part of a store page URL that identifies the asset.
 */
export function createOwnedAssetsWriter(
  provider: LoginProvider,
  virtualBundles: Collection<VirtualBundle>,
  localBundles: BundleInfo[],
  getUrlKey: (url: string) => string | undefined,
) {
  const keyOf = (url: string | undefined) => (url ? getUrlKey(url) : undefined);
  const localKeys = new Set(localBundles.map((b) => keyOf(b.bundle.sourceUrl)));
  const existing = new Map(virtualBundles.find().map((b) => [keyOf(b.sourceUrl), b]));

  return (asset: OwnedAsset) => {
    const key = keyOf(asset.sourceUrl);
    if (!key || localKeys.has(key)) return;

    const bundle = existing.get(key);
    if (!bundle) {
      const inserted = virtualBundles.insertOne({ id: v4(), sourceType: provider, ...asset });
      if (inserted) existing.set(key, inserted);
      return;
    }

    const missesTags = !bundle.tags?.length && !!asset.tags?.length;
    if (bundle.sourceType !== provider || (!bundle.previewUrl && asset.previewUrl) || missesTags) {
      bundle.sourceType = provider;
      bundle.sourceId = asset.sourceId;
      bundle.previewUrl ||= asset.previewUrl;
      if (missesTags) bundle.tags = asset.tags;
      virtualBundles.update(bundle);
    }
  };
}
