/* eslint-disable no-await-in-loop */
import path from 'path';
import { dialog, safeStorage } from 'electron';
import log from 'electron-log/main';
import ElectronStore from 'electron-store';
import {
  archiveExtensions,
  ITCH_OWNED_COLLECTION,
  LoginProvider,
  StoreSchema,
} from 'shared/constants';
import { getBundles } from '../bundles-api';
import { createOwnedAssetsWriter, OwnedAsset, parseDate, StoreError } from './store-importer';

// Documented at https://itch.io/docs/api/serverside. It needs an API key the user creates, as the
// scopes OAuth apps can ask for don't include reading the contents of collections.
const API_URL = 'https://api.itch.io';
const PAGE_SIZE = 500;
const GAME_CLASSIFICATIONS = new Set(['game', 'game_mod', 'physical_game']);

interface ItchGame {
  id: number;
  title?: string;
  url?: string;
  short_text?: string;
  cover_url?: string;
  classification?: string;
  user?: { username?: string; display_name?: string };
}

interface ItchCollection {
  id: number;
  title?: string;
  games_count?: number;
}

/** Either a download key or an entry of a collection, both wrap a game the same way */
interface ItchEntry {
  id?: number;
  created_at?: string;
  game?: ItchGame;
}

interface ItchUpload {
  id: number;
  filename?: string;
  display_name?: string;
  size?: number;
  storage?: 'hosted' | 'build' | 'external';
}

/** Lua can't tell empty lists from empty objects, so itch.io sends `{}` for them */
const toList = <T>(value: T[] | object | undefined): T[] => (Array.isArray(value) ? value : []);

async function request<T>(apiKey: string, endpoint: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${API_URL}${endpoint}`, {
    signal,
    headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
  });
  const data = await response.json().catch(() => undefined);
  const errors = toList<string>(data?.errors);

  if (response.status === 401 || errors.includes('invalid key')) {
    throw new StoreError('Not signed in to itch.io. Sign in from Settings > Accounts.');
  }
  if (!response.ok || errors.length > 0 || !data) {
    throw new Error(
      `itch.io request failed: ${errors.join(', ') || `unexpected response (${response.status})`}`,
    );
  }
  return data as T;
}

const getUrlKey = (url: string) =>
  url.match(/^https?:\/\/([\w-]+\.itch\.io\/[\w-]+)/i)?.[1].toLowerCase();

function toOwnedAsset({ game, created_at: createdAt }: ItchEntry): OwnedAsset | undefined {
  if (!game?.id || !game.title || !game.url) return undefined;

  const author = game.user?.display_name || game.user?.username;
  const description = [game.short_text, author && `By ${author}`].filter(Boolean).join('\n\n');
  return {
    sourceId: `${game.id}`,
    sourceUrl: game.url,
    name: game.title,
    date: parseDate(createdAt),
    previewUrl: game.cover_url,
    description: description || undefined,
  };
}

const formatSize = (size?: number) => (size ? ` (${(size / 1024 ** 2).toFixed(1)} MB)` : '');

async function chooseUpload(name: string, uploads: ItchUpload[], signal?: AbortSignal) {
  if (uploads.length === 1) return uploads[0];

  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: 'Download from itch.io',
    message: `${name} has several files. Which one should be downloaded?`,
    buttons: [
      ...uploads.map((u) => `${u.display_name || u.filename}${formatSize(u.size)}`),
      'Cancel',
    ],
    cancelId: uploads.length,
    signal,
  });
  if (!uploads[response]) throw new Error('Canceled Download');
  return uploads[response];
}

export default function InstallItchImporter(store: ElectronStore<StoreSchema>, db: Loki) {
  const getApiKey = () => {
    const encrypted = store.get('itchApiKey');
    if (encrypted) {
      try {
        return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
      } catch (error) {
        // The settings were copied from another computer or user
        log.warn('Could not decrypt the itch.io API key', error);
      }
    }
    throw new StoreError('Not signed in to itch.io. Sign in from Settings > Accounts.');
  };

  const getPage = async (collection: string, page: number, signal?: AbortSignal) => {
    const params = new URLSearchParams({ page: `${page}`, per_page: `${PAGE_SIZE}` });
    if (collection === ITCH_OWNED_COLLECTION) {
      const endpoint = `/profile/owned-keys?${params}`;
      const data = await request<{ owned_keys?: ItchEntry[] }>(getApiKey(), endpoint, signal);
      return toList<ItchEntry>(data.owned_keys);
    }
    const endpoint = `/collections/${encodeURIComponent(collection)}/collection-games?${params}`;
    const data = await request<{ collection_games?: ItchEntry[] }>(getApiKey(), endpoint, signal);
    return toList<ItchEntry>(data.collection_games);
  };

  return {
    getCollections: async () => {
      const data = await request<{ collections?: ItchCollection[] }>(
        getApiKey(),
        '/profile/collections',
      );
      return toList<ItchCollection>(data.collections).map(({ id, title, games_count: count }) => ({
        id: `${id}`,
        name: title || `Collection ${id}`,
        count,
      }));
    },
    import: async (abort, progress, options) => {
      const collections = options?.collections ?? [ITCH_OWNED_COLLECTION];
      const write = createOwnedAssetsWriter(
        LoginProvider.Itch,
        db.getCollection<VirtualBundle>('bundles'),
        await getBundles(store),
        getUrlKey,
      );

      for (let i = 0; i < collections.length; i += 1) {
        // Pages can have fewer entries than asked for, only an empty one is the last
        for (let page = 1; ; page += 1) {
          abort?.throwIfAborted();
          const entries = await getPage(collections[i], page, abort);
          if (entries.length === 0) break;

          entries
            .filter(
              ({ game }) =>
                options?.includeGames || !GAME_CLASSIFICATIONS.has(game?.classification ?? ''),
            )
            .forEach((entry) => {
              const asset = toOwnedAsset(entry);
              if (asset) write(asset);
            });
        }
        progress?.((i + 1) / collections.length);
      }
    },
    isLoggedIn: async () => {
      try {
        await request(getApiKey(), '/profile');
        return true;
      } catch (error) {
        if (error instanceof StoreError) return false;
        throw error;
      }
    },
    login: async (credentials) => {
      const apiKey = credentials?.trim();
      if (!apiKey) throw new Error('Enter an itch.io API key');
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('This system has no secure storage to keep the API key in');
      }

      await request(apiKey, '/profile').catch((error) => {
        throw error instanceof StoreError ? new Error("itch.io didn't accept the API key") : error;
      });
      store.set('itchApiKey', safeStorage.encryptString(apiKey).toString('base64'));
    },
    logout: async () => store.delete('itchApiKey'),
    getDownload: async ({ name, sourceId }, abort) => {
      if (!sourceId) throw new Error(`Bundle ${name} has no source ID`);

      const apiKey = getApiKey();
      const owned = await request<{ owned_keys?: ItchEntry[] }>(
        apiKey,
        `/profile/owned-keys?game_ids=${encodeURIComponent(sourceId)}`,
        abort,
      );
      // Different keys can give access to different files. Free ones need no key.
      const keys: (number | undefined)[] = toList<ItchEntry>(owned.owned_keys).map((k) => k.id);
      if (keys.length === 0) keys.push(undefined);

      const uploads = new Map<number, ItchUpload & { query: string }>();
      for (let i = 0; i < keys.length; i += 1) {
        const query = keys[i] ? `?download_key_id=${keys[i]}` : '';
        const endpoint = `/games/${encodeURIComponent(sourceId)}/uploads${query}`;
        const data = await request<{ uploads?: ItchUpload[] }>(apiKey, endpoint, abort);
        toList<ItchUpload>(data.uploads)
          .filter((u) => u.storage !== 'external' && !uploads.has(u.id))
          .forEach((u) => uploads.set(u.id, { ...u, query }));
      }

      const files = Array.from(uploads.values());
      if (files.length === 0) {
        throw new Error(
          `itch.io has no files to download for ${name}. It may have to be bought or claimed first.`,
        );
      }
      const archives = files.filter((u) =>
        archiveExtensions.includes(path.extname(u.filename ?? '').toLowerCase()),
      );
      if (archives.length === 0) {
        throw new Error(
          `Only ${archiveExtensions.join(', ')} files are supported, but ${name} has ${files.map((u) => u.filename).join(', ')}`,
        );
      }

      const upload = (await chooseUpload(name, archives, abort)) as (typeof archives)[number];
      return {
        url: `${API_URL}/uploads/${upload.id}/download${upload.query}`,
        fileName: upload.filename!,
        headers: { Authorization: `Bearer ${apiKey}` },
      };
    },
  } satisfies BundleImporter;
}
