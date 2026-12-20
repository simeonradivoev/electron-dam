import { Button, Icon, Menu, MenuItem, showContextMenu } from '@blueprintjs/core';
import { useQuery } from '@tanstack/react-query';
import cn from 'classnames';
import { basename, normalize } from 'pathe';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from 'renderer/contexts/AppContext';
import startFileDrag from 'renderer/scripts/file-drag';
import { getIcon } from 'renderer/scripts/file-tree';
import { QueryKeys } from 'renderer/scripts/utils';
import { similarSoundsPrefix } from 'shared/constants';
import { useLocalStorage } from 'usehooks-ts';
import AddToCollectionMenu, { useCollections } from '../Collections/AddToCollectionMenu';

const MAX_SHOWN = 6;

function formatSeconds(seconds: number) {
  const whole = Math.round(seconds);
  return seconds < 10
    ? `${seconds.toFixed(1)} s`
    : `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function SoundThumbnail({ path }: { path: string }) {
  const [valid, setValid] = useState(true);
  useEffect(() => setValid(true), [path]);
  return valid ? (
    <img
      alt=""
      draggable={false}
      src={`thumb://${escape(normalize(path))}`}
      onError={() => setValid(false)}
    />
  ) : (
    <Icon icon={getIcon(path)} />
  );
}

/** The sounds most like this one, if sound search processed it already */
export default function SimilarSounds({ path }: { path: string }) {
  const { viewInExplorer } = useApp();
  const navigate = useNavigate();
  const [playing, setPlaying] = useState<string>();
  const audioRef = useRef<HTMLAudioElement>(null);
  // The same as the player's, so that sounds can be compared
  const [volume] = useLocalStorage('volume', 0.5);
  const [muted] = useLocalStorage('muted', false);
  const { data: sounds } = useQuery({
    queryKey: [QueryKeys.indexedSounds, 'similar', path],
    queryFn: () => window.api.getSimilarSounds(path, MAX_SHOWN),
    staleTime: 0,
  });

  const { data: collections } = useCollections();

  useEffect(() => setPlaying(undefined), [path]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume;
      audioRef.current.muted = muted;
    }
  }, [volume, muted]);

  // Started here rather than with autoplay, so that it never starts at full volume
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.volume = volume;
      audio.muted = muted;
      audio.play().catch(() => setPlaying(undefined));
    }
    // Only when another sound is chosen, the volume is kept in sync above
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  if (!sounds?.length) {
    return null;
  }
  return (
    <section className="similar-sounds">
      <header>
        <strong>Similar Sounds</strong>
        <Button
          size="small"
          variant="minimal"
          text="Show All"
          onClick={() =>
            navigate(`/search/${encodeURIComponent(similarSoundsPrefix + normalize(path))}/0`)
          }
        />
      </header>
      <ul>
        {sounds.map((sound) => {
          const isPlaying = playing === sound.path;
          const name = basename(normalize(sound.path));
          return (
            <li
              key={sound.path}
              className={cn('similar-sound', { playing: isPlaying })}
              title={sound.path}
              draggable
              onDragStart={(e) => startFileDrag(e, [sound.path])}
              onContextMenu={(e) =>
                showContextMenu({
                  content: (
                    <Menu>
                      <MenuItem
                        icon="folder-open"
                        text="View In Explorer"
                        onClick={() => viewInExplorer(sound.path)}
                      />
                      <MenuItem
                        icon="volume-up"
                        text="Find Similar Sounds"
                        onClick={() =>
                          navigate(
                            `/search/${encodeURIComponent(similarSoundsPrefix + normalize(sound.path))}/0`,
                          )
                        }
                      />
                      <AddToCollectionMenu
                        paths={[sound.path]}
                        collections={collections}
                        onCreated={(id) => navigate(`/collections/${encodeURIComponent(id)}`)}
                      />
                    </Menu>
                  ),
                  targetOffset: { left: e.clientX, top: e.clientY },
                })
              }
            >
              <button
                type="button"
                className="similar-sound-open"
                onClick={() => viewInExplorer(sound.path)}
              >
                <span className="similar-sound-thumbnail">
                  <SoundThumbnail path={sound.path} />
                </span>
                <span className="similar-sound-name">{name}</span>
              </button>
              <Button
                className="similar-sound-play"
                size="small"
                intent={isPlaying ? 'primary' : 'none'}
                icon={isPlaying ? 'stop' : 'play'}
                aria-label={isPlaying ? `Stop ${name}` : `Play ${name}`}
                onClick={() => setPlaying(isPlaying ? undefined : sound.path)}
              />
              {sound.seconds !== undefined && (
                <span className="similar-sound-length">{formatSeconds(sound.seconds)}</span>
              )}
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
    </section>
  );
}
