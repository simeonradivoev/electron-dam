import {
  Alert,
  Button,
  EditableText,
  Icon,
  InputGroup,
  Menu,
  MenuDivider,
  MenuItem,
  NonIdealState,
  showContextMenu,
  Spinner,
  Tag,
} from '@blueprintjs/core';
import { useQuery } from '@tanstack/react-query';
import cn from 'classnames';
import { basename, dirname, normalize } from 'pathe';
import { KeyboardEvent, MouseEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Split from 'react-split';
import { useApp } from 'renderer/contexts/AppContext';
import startFileDrag from 'renderer/scripts/file-drag';
import { ShowAppToaster } from 'renderer/scripts/toaster';
import { getErrorMessage, QueryKeys } from 'renderer/scripts/utils';
import { FileType, similarSoundsPrefix } from 'shared/constants';
import { useLocalStorage } from 'usehooks-ts';
import FileInfoPanel from '../FileInfoPanel/FileInfoPanel';
import { SoundThumbnail } from '../FileInfoPanel/SimilarSounds';
import AddToCollectionMenu, { getNewCollectionName, useCollections } from './AddToCollectionMenu';

const lastCollectionKey = 'last-collection';

function showError(action: string) {
  return (error: unknown) =>
    ShowAppToaster({ message: `Could not ${action}: ${getErrorMessage(error)}`, intent: 'danger' });
}

function plural(count: number) {
  return count === 1 ? '1 file' : `${count} files`;
}

/** Removes files, with a way to put them back */
async function removeItems(collection: AssetCollection, paths: string[]) {
  if (paths.length === 0) {
    return;
  }
  const undo = () =>
    window.api.addToCollection(collection.id, paths).catch(showError('add them back'));
  try {
    const removed = await window.api.removeFromCollection(collection.id, paths);
    ShowAppToaster({
      message: `Removed ${plural(removed)} from ${collection.name}`,
      icon: 'bookmark',
      action: { text: 'Undo', onClick: undo },
    });
  } catch (error) {
    showError('remove them')(error);
  }
}

function CollectionItems({ collection }: { collection: AssetCollection }) {
  const navigate = useNavigate();
  const { viewInExplorer } = useApp();
  const { data: collections } = useCollections();
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string>();
  const [playing, setPlaying] = useState<string>();
  const [sideBarSize, setSideBarSize] = useLocalStorage('collection-split', 60);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [volume] = useLocalStorage('volume', 0.5);
  const [muted] = useLocalStorage('muted', false);

  const items = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return collection.items.filter((item) =>
      words.every((word) => item.path.toLowerCase().includes(word)),
    );
  }, [collection.items, filter]);
  const missing = useMemo(
    () => collection.items.filter((item) => item.missing).map((item) => item.path),
    [collection.items],
  );

  // Selections of files that were removed or of another collection don't apply
  useEffect(() => {
    const paths = new Set(collection.items.map((item) => item.path));
    setSelected((current) => {
      const kept = current.filter((path) => paths.has(path));
      return kept.length === current.length ? current : kept;
    });
  }, [collection.items]);
  useEffect(() => {
    setSelected([]);
    setPlaying(undefined);
  }, [collection.id]);

  // Started here rather than with autoplay, so that it never starts at full volume
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.volume = volume;
      audio.muted = muted;
      audio.play().catch(() => setPlaying(undefined));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume;
      audioRef.current.muted = muted;
    }
  }, [volume, muted]);

  const select = (e: MouseEvent, path: string) => {
    if (e.shiftKey && anchor) {
      const paths = items.map((item) => item.path);
      const [from, to] = [paths.indexOf(anchor), paths.indexOf(path)].sort((a, b) => a - b);
      if (from >= 0) {
        setSelected(paths.slice(from, to + 1));
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      setSelected((current) =>
        current.includes(path) ? current.filter((p) => p !== path) : [...current, path],
      );
    } else {
      setSelected([path]);
    }
    setAnchor(path);
  };

  /** What an action on a file applies to: the selection if the file is part of it */
  const targetsOf = (path: string) => (selected.includes(path) ? selected : [path]);

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
      return;
    }
    if (e.key === 'Delete' && selected.length > 0) {
      e.preventDefault();
      removeItems(collection, selected);
    } else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      setSelected(items.map((item) => item.path));
    } else if (e.key === 'Escape') {
      setSelected([]);
    }
  };

  const handleContextMenu = (e: MouseEvent, item: AssetCollectionItem) => {
    e.preventDefault();
    const targets = targetsOf(item.path);
    if (!selected.includes(item.path)) {
      setSelected([item.path]);
      setAnchor(item.path);
    }
    const existing = targets.filter(
      (path) => !collection.items.find((i) => i.path === path)?.missing,
    );
    showContextMenu({
      content: (
        <Menu>
          <MenuItem
            icon="folder-open"
            text="View In Explorer"
            disabled={item.missing}
            onClick={() => viewInExplorer(item.path)}
          />
          {item.fileType === FileType.Audio && !item.missing && (
            <MenuItem
              icon="volume-up"
              text="Find Similar Sounds"
              onClick={() =>
                navigate(
                  `/search/${encodeURIComponent(similarSoundsPrefix + normalize(item.path))}/0`,
                )
              }
            />
          )}
          <AddToCollectionMenu
            paths={existing}
            collections={collections?.filter((c) => c.id !== collection.id)}
            onCreated={(id) => navigate(`/collections/${encodeURIComponent(id)}`)}
          />
          <MenuDivider />
          <MenuItem
            icon="remove"
            intent="danger"
            text={targets.length > 1 ? `Remove ${targets.length} Files` : 'Remove From Collection'}
            onClick={() => removeItems(collection, targets)}
          />
        </Menu>
      ),
      targetOffset: { left: e.clientX, top: e.clientY },
    });
  };

  const grid = (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div className="collection-items y-scroll" tabIndex={-1} onKeyDown={handleKeyDown}>
      <div className="collection-toolbar">
        <InputGroup
          type="search"
          leftIcon="filter"
          placeholder="Filter by name or folder"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {selected.length > 0 && (
          <Button
            icon="remove"
            variant="minimal"
            intent="danger"
            text={`Remove ${selected.length} Selected`}
            onClick={() => removeItems(collection, selected)}
          />
        )}
        {missing.length > 0 && (
          <Button
            icon="clean"
            variant="minimal"
            text={`Remove ${missing.length} Missing`}
            title="Files that were moved or deleted since they were added"
            onClick={() => removeItems(collection, missing)}
          />
        )}
      </div>
      {collection.items.length === 0 && (
        <NonIdealState
          icon="bookmark"
          title="Nothing in this collection yet"
          description="Right click files in the explorer, search results or similar sounds and choose Add to Collection."
        />
      )}
      <ul>
        {items.map((item) => {
          const isPlaying = playing === item.path;
          const name = basename(normalize(item.path));
          return (
            <li
              key={item.path}
              className={cn('collection-item', {
                playing: isPlaying,
                selected: selected.includes(item.path),
                missing: item.missing,
              })}
              title={item.missing ? `${item.path} (missing)` : item.path}
              draggable={!item.missing}
              onDragStart={(e) => startFileDrag(e, targetsOf(item.path))}
              onContextMenu={(e) => handleContextMenu(e, item)}
            >
              <button
                type="button"
                className="collection-item-open"
                onClick={(e) => select(e, item.path)}
                onDoubleClick={() => !item.missing && viewInExplorer(item.path)}
              >
                <span className="collection-item-thumbnail">
                  {item.missing ? (
                    <Icon icon="warning-sign" />
                  ) : (
                    <SoundThumbnail path={item.path} />
                  )}
                </span>
                <span className="collection-item-name">{name}</span>
                <span className="collection-item-folder">{dirname(normalize(item.path))}</span>
              </button>
              {item.fileType === FileType.Audio && !item.missing && (
                <Button
                  className="collection-item-play"
                  size="small"
                  intent={isPlaying ? 'primary' : 'none'}
                  icon={isPlaying ? 'stop' : 'play'}
                  aria-label={isPlaying ? `Stop ${name}` : `Play ${name}`}
                  onClick={() => setPlaying(isPlaying ? undefined : item.path)}
                />
              )}
              {item.missing && (
                <Tag className="collection-item-missing" intent="warning" minimal>
                  Missing
                </Tag>
              )}
              <Button
                className="collection-item-remove"
                size="small"
                variant="minimal"
                icon="cross"
                aria-label={`Remove ${name}`}
                title="Remove from collection"
                onClick={() => removeItems(collection, [item.path])}
              />
            </li>
          );
        })}
      </ul>
      {playing && (
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <audio
          key={playing}
          ref={audioRef}
          src={`app://${normalize(playing)}`}
          onEnded={() => setPlaying(undefined)}
          onError={() => setPlaying(undefined)}
        />
      )}
    </div>
  );

  const focused = collection.items.find((item) => item.path === selected[0]);
  return (
    <Split
      direction="horizontal"
      cursor="col-resize"
      className="collection-split"
      snapOffset={30}
      minSize={200}
      expandToMin={false}
      gutterSize={5}
      sizes={[sideBarSize, 100 - sideBarSize]}
      onDragEnd={(size) => setSideBarSize(size[0])}
    >
      {grid}
      <div className="collection-file">
        {focused && !focused.missing ? (
          <FileInfoPanel allowTagEditing={false} showSource item={focused.path} />
        ) : (
          <NonIdealState icon="eye-open">Select a file to view</NonIdealState>
        )}
      </div>
    </Split>
  );
}

function CollectionView({ id }: { id: string }) {
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);
  const { data: collection, isPending } = useQuery({
    queryKey: [QueryKeys.collections, id],
    queryFn: () => window.api.getCollection(id),
  });
  // Edited here and saved when confirmed, as each change is a write
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  useEffect(() => {
    setName(collection?.name ?? '');
    setDescription(collection?.description ?? '');
  }, [collection?.name, collection?.description]);

  if (isPending) {
    return <Spinner />;
  }
  if (!collection) {
    return <NonIdealState icon="bookmark" title="This collection doesn't exist anymore" />;
  }

  const update = (changes: { name?: string; description?: string }) =>
    window.api.updateCollection(collection.id, changes).catch((error) => {
      setName(collection.name);
      setDescription(collection.description ?? '');
      showError('rename the collection')(error);
    });

  return (
    <div className="collection-view">
      <header className="collection-header">
        <h2>
          <EditableText
            value={name}
            maxLength={100}
            placeholder="Name"
            onChange={setName}
            onConfirm={(value) => value.trim() !== collection.name && update({ name: value })}
          />
        </h2>
        <Tag minimal round>
          {plural(collection.items.length)}
        </Tag>
        <Button
          icon="trash"
          variant="minimal"
          intent="danger"
          text="Delete Collection"
          onClick={() => setDeleting(true)}
        />
      </header>
      <EditableText
        className="collection-description"
        multiline
        minLines={1}
        maxLines={6}
        maxLength={2000}
        placeholder="Add a description, it helps agents too"
        value={description}
        onChange={setDescription}
        onConfirm={(value) =>
          value.trim() !== (collection.description ?? '') && update({ description: value })
        }
      />
      <CollectionItems collection={collection} />
      <Alert
        icon="trash"
        intent="danger"
        isOpen={deleting}
        confirmButtonText="Delete"
        cancelButtonText="Cancel"
        canOutsideClickCancel
        canEscapeKeyCancel
        onCancel={() => setDeleting(false)}
        onConfirm={() => {
          setDeleting(false);
          window.api
            .deleteCollection(collection.id)
            .then(() => navigate('/collections'))
            .catch(showError('delete the collection'));
        }}
      >
        Delete the collection {collection.name}? The {plural(collection.items.length)} in it are
        kept.
      </Alert>
    </div>
  );
}

export default function CollectionsPage() {
  const navigate = useNavigate();
  const { collectionId } = useParams();
  const [lastCollection, setLastCollection] = useLocalStorage<string | undefined>(
    lastCollectionKey,
    undefined,
  );
  const { data: collections, isPending } = useCollections();

  const knownId = (id: string | undefined) =>
    id && collections?.some((c) => c.id === id) ? id : undefined;
  const selectedId = collectionId ?? knownId(lastCollection) ?? collections?.[0]?.id;

  useEffect(() => {
    if (collectionId) {
      setLastCollection(collectionId);
    }
  }, [collectionId, setLastCollection]);

  const open = (id: string) => navigate(`/collections/${encodeURIComponent(id)}`);
  const create = () =>
    window.api
      .createCollection(getNewCollectionName(collections))
      .then((created) => open(created.id))
      .catch(showError('create a collection'));

  return (
    <div className="collections-page">
      <nav className="collections-list">
        <header>
          <h2>Collections</h2>
          <Button icon="add" variant="minimal" title="New collection" onClick={create} />
        </header>
        {isPending && <Spinner />}
        <Menu>
          {collections?.map((collection) => (
            <MenuItem
              key={collection.id}
              icon="bookmark"
              text={collection.name}
              title={collection.description}
              label={String(collection.itemCount)}
              active={collection.id === selectedId}
              onClick={() => open(collection.id)}
            />
          ))}
        </Menu>
        {collections?.length === 0 && (
          <NonIdealState
            icon="bookmark"
            title="No collections"
            description="Keep sounds and other files for later."
            action={<Button icon="add" text="New Collection" onClick={create} />}
          />
        )}
      </nav>
      <div className="collections-content">
        {selectedId ? (
          <CollectionView key={selectedId} id={selectedId} />
        ) : (
          !isPending && <NonIdealState icon="bookmark" description="Select a collection" />
        )}
      </div>
    </div>
  );
}
