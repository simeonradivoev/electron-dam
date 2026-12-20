import { Button, Classes } from '@blueprintjs/core';
import { useQuery } from '@tanstack/react-query';
import cn from 'classnames';
import { basename, normalize } from 'pathe';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from 'renderer/contexts/AppContext';
import { QueryKeys } from 'renderer/scripts/utils';
import { similarSoundsPrefix } from 'shared/constants';

const MAX_SHOWN = 5;

function formatSeconds(seconds: number) {
  const whole = Math.round(seconds);
  return seconds < 10
    ? `${seconds.toFixed(1)} s`
    : `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** The sounds most like this one, if sound search processed it already */
export default function SimilarSounds({ path }: { path: string }) {
  const { viewInExplorer } = useApp();
  const navigate = useNavigate();
  const [playing, setPlaying] = useState<string>();
  const { data: sounds } = useQuery({
    queryKey: [QueryKeys.indexedSounds, 'similar', path],
    queryFn: () => window.api.getSimilarSounds(path, MAX_SHOWN),
    staleTime: 0,
  });

  useEffect(() => setPlaying(undefined), [path]);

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
        {sounds.map((sound) => (
          <li key={sound.path}>
            <Button
              size="small"
              variant="minimal"
              icon={playing === sound.path ? 'stop' : 'play'}
              aria-label={playing === sound.path ? 'Stop' : 'Play'}
              onClick={() => setPlaying(playing === sound.path ? undefined : sound.path)}
            />
            <Button
              className="similar-sound-name"
              size="small"
              variant="minimal"
              alignText="start"
              ellipsizeText
              title={sound.path}
              text={basename(normalize(sound.path))}
              onClick={() => viewInExplorer(sound.path)}
            />
            <span className={cn(Classes.TEXT_MUTED, Classes.TEXT_SMALL)}>
              {sound.seconds !== undefined && formatSeconds(sound.seconds)}
            </span>
          </li>
        ))}
      </ul>
      {playing && (
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <audio
          key={playing}
          autoPlay
          src={`app://${normalize(playing)}`}
          onEnded={() => setPlaying(undefined)}
          onError={() => setPlaying(undefined)}
        />
      )}
    </section>
  );
}
