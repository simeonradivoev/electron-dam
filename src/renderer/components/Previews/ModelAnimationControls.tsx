import { Button, ButtonGroup, HTMLSelect, Slider, Tooltip } from '@blueprintjs/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ModelPreview } from 'renderer/scripts/model-preview';
import { useEvent } from 'renderer/scripts/utils';
import { ThreeViewer } from 'threepipe/lib/index';
import { useLocalStorage } from 'usehooks-ts';

type Props = {
  viewer: ThreeViewer;
  preview: ModelPreview;
};

const speeds = [0.1, 0.25, 0.5, 1, 1.5, 2];
// How often the slider follows the animation, in milliseconds
const timeInterval = 50;

function ModelAnimationControls({ viewer, preview }: Props) {
  const [playing, setPlaying] = useLocalStorage('animation-playing', true);
  const [loop, setLoop] = useLocalStorage('animation-loop', true);
  const [speed, setSpeed] = useLocalStorage('animation-speed', 1);
  const [follow, setFollow] = useLocalStorage('animation-follow', true);
  const [skeleton, setSkeleton] = useState(preview.showSkeleton);
  const [clip, setClip] = useState(preview.clip);
  const [time, setTime] = useState(preview.time);
  // The animation holds while the time is dragged, but still counts as playing
  const draggingRef = useRef(false);
  const playable = clip >= 0 && !preview.clips[clip].still;

  const redraw = useCallback(() => {
    viewer.renderManager.resetShadows();
    viewer.setDirty();
  }, [viewer]);

  useEffect(() => {
    preview.follow = follow;
    preview.seek(preview.time);
    redraw();
  }, [preview, follow, redraw]);

  useEffect(() => {
    if (!playing || !playable) {
      return undefined;
    }
    let last = performance.now();
    let lastShown = 0;
    const onFrame = () => {
      const now = performance.now();
      // Don't jump after the app was in the background
      const delta = Math.min((now - last) / 1000, 0.1);
      last = now;
      if (draggingRef.current) {
        return;
      }
      const more = preview.advance(delta * speed, loop);
      redraw();
      if (!more) {
        setPlaying(false);
      }
      if (!more || now - lastShown >= timeInterval) {
        lastShown = now;
        setTime(preview.time);
      }
    };
    viewer.addEventListener('preFrame', onFrame);
    return () => viewer.removeEventListener('preFrame', onFrame);
  }, [viewer, preview, playing, playable, loop, speed, redraw, setPlaying]);

  const seek = (value: number) => {
    preview.seek(value);
    setTime(preview.time);
    redraw();
  };

  const handlePlay = () => {
    if (!playing && preview.time >= preview.duration) {
      seek(0);
    }
    setPlaying(!playing);
  };

  useEvent(document, 'quickAction', () => {
    if (playable) {
      handlePlay();
    }
  });

  const handleClip = (index: number) => {
    preview.setClip(index);
    setClip(index);
    setTime(0);
    redraw();
  };

  return (
    <div className="animation-controls">
      {playable && (
        <>
          <ButtonGroup>
            <Button
              icon={playing ? 'pause' : 'play'}
              intent={playing ? 'primary' : 'none'}
              aria-label={playing ? 'Pause' : 'Play'}
              onClick={handlePlay}
            />
            <Tooltip content="Loop">
              <Button
                icon="repeat"
                aria-label="Loop"
                active={loop}
                onClick={() => setLoop(!loop)}
              />
            </Tooltip>
          </ButtonGroup>
          <Slider
            className="animation-time"
            labelRenderer={false}
            min={0}
            max={preview.duration}
            stepSize={preview.duration / 1000}
            value={Math.min(time, preview.duration)}
            onChange={(value) => {
              draggingRef.current = true;
              seek(value);
            }}
            onRelease={() => {
              draggingRef.current = false;
            }}
          />
          <span className="animation-label">
            {time.toFixed(2)} / {preview.duration.toFixed(2)} s
          </span>
          <HTMLSelect
            aria-label="Speed"
            title="Speed"
            value={speed}
            options={speeds.map((value) => ({ value, label: `${value}x` }))}
            onChange={(e) => setSpeed(Number(e.currentTarget.value))}
          />
        </>
      )}
      {preview.clips.length > 0 && (
        <HTMLSelect
          className="animation-clip"
          aria-label="Animation"
          title={preview.clips[clip]?.name}
          value={clip}
          options={[
            { value: -1, label: 'Rest pose' },
            ...preview.clips.map(({ name }, value) => ({ value, label: name })),
          ]}
          onChange={(e) => handleClip(Number(e.currentTarget.value))}
        />
      )}
      {preview.hasSkeleton && (
        <ButtonGroup>
          {playable && preview.travels && (
            <Tooltip content="Follow movement">
              <Button
                icon="locate"
                aria-label="Follow movement"
                active={follow}
                onClick={() => setFollow(!follow)}
              />
            </Tooltip>
          )}
          {preview.hasMeshes && (
            <Tooltip content="Show skeleton">
              <Button
                icon="graph"
                aria-label="Show skeleton"
                active={skeleton}
                onClick={() => {
                  preview.showSkeleton = !skeleton;
                  setSkeleton(!skeleton);
                  redraw();
                }}
              />
            </Tooltip>
          )}
        </ButtonGroup>
      )}
    </div>
  );
}

export default ModelAnimationControls;
