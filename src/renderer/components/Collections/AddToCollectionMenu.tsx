/* eslint-disable react/require-default-props */
import { MenuDivider, MenuItem } from '@blueprintjs/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { ShowAppToaster } from 'renderer/scripts/toaster';
import { getErrorMessage, QueryKeys } from 'renderer/scripts/utils';

const NEW_NAME = 'New Collection';

/** "New Collection", or with the first number that isn't taken yet */
export function getNewCollectionName(collections: AssetCollectionSummary[] | undefined) {
  const taken = new Set(collections?.map((c) => c.name.toLowerCase()));
  let name = NEW_NAME;
  for (let i = 2; taken.has(name.toLowerCase()); i += 1) {
    name = `${NEW_NAME} ${i}`;
  }
  return name;
}

export function useCollections() {
  return useQuery({
    queryKey: [QueryKeys.collections],
    queryFn: () => window.api.getCollections(),
  });
}

/** Keeps the collections up to date, also when an agent changed them */
export function useCollectionsSync() {
  const client = useQueryClient();
  useEffect(
    () =>
      window.apiCallbacks.collectionsChanged(() =>
        client.invalidateQueries({ queryKey: [QueryKeys.collections] }),
      ),
    [client],
  );
}

function plural(count: number) {
  return count === 1 ? '1 file' : `${count} files`;
}

interface Props {
  paths: string[];
  /** From `useCollections`, as menus shown with `showContextMenu` have no query client */
  collections: AssetCollectionSummary[] | undefined;
  /** Called with a collection that was created */
  onCreated?: (id: string) => void;
}

/** A submenu that adds files to a collection, or a new one */
export default function AddToCollectionMenu({ paths, collections, onCreated }: Props) {
  const report = (promise: Promise<string>) =>
    promise.then(
      (message) => ShowAppToaster({ message, intent: 'success', icon: 'bookmark' }),
      (error) =>
        ShowAppToaster({ message: `Could not add: ${getErrorMessage(error)}`, intent: 'danger' }),
    );

  return (
    <MenuItem icon="bookmark" text="Add to Collection" disabled={paths.length === 0}>
      {collections?.map((collection) => (
        <MenuItem
          key={collection.id}
          text={collection.name}
          label={String(collection.itemCount)}
          onClick={() =>
            report(
              window.api.addToCollection(collection.id, paths).then((added) => {
                if (added === 0) {
                  return `Already in ${collection.name}`;
                }
                return `Added ${plural(added)} to ${collection.name}`;
              }),
            )
          }
        />
      ))}
      {!!collections?.length && <MenuDivider />}
      <MenuItem
        icon="add"
        text="New Collection"
        onClick={() =>
          report(
            window.api
              .createCollection(getNewCollectionName(collections), paths)
              .then((created) => {
                onCreated?.(created.id);
                return `Added ${plural(created.itemCount)} to ${created.name}`;
              }),
          )
        }
      />
    </MenuItem>
  );
}
