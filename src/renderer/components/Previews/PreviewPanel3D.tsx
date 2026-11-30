import { isDarkTheme } from '@blueprintjs/core/lib/esm/common/utils';
import log from 'electron-log/renderer';
import { dirname, basename, isAbsolute } from 'pathe';
import React, { useEffect, useState } from 'react';
import { FBXLoaderWithAxes } from 'renderer/scripts/fbx-loader';
import { ModelPreview } from 'renderer/scripts/model-preview';
import { ShowAppToaster } from 'renderer/scripts/toaster';
import {
  SSAAPlugin,
  HemisphereLight,
  Importer,
  Object3D,
  STLLoadPlugin,
  ThreeViewer,
} from 'threepipe/lib/index';
import ModelAnimationControls from './ModelAnimationControls';

type Props = {
  importedMesh: string | undefined;
};

function showError(message: string) {
  ShowAppToaster({ message, intent: 'danger', icon: 'model' });
}

function PreviewPanel3D({ importedMesh }: Props) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [viewer, setViewer] = useState<ThreeViewer>();
  const [preview, setPreview] = useState<ModelPreview>();

  useEffect(() => {
    // Each viewer gets its own canvas, as the context of a canvas can't be used after it's lost
    const canvas = document.createElement('canvas');
    canvas.id = 'three-canvas';
    containerRef.current?.appendChild(canvas);
    const newViewer = new ThreeViewer({
      canvas,
      plugins: [STLLoadPlugin, SSAAPlugin],
      // SSAA only works on what stands still
      msaa: true,
      backgroundColor: isDarkTheme(containerRef.current) ? '#1c2127' : '#f6f7f9',
      // Models are disposed when another one is opened
      cacheImportedAssets: false,
    });
    const { importer } = newViewer.assetManager;
    importer.addEventListener('importFile', (e) => {
      if (e.state === 'error' && e.error) {
        showError(e.error.message);
      }
    });
    importer.removeImporter(...importer.importers.filter((i) => i.mime?.includes('model/fbx')));
    importer.addImporter(new Importer(FBXLoaderWithAxes, ['fbx'], ['model/fbx'], true));

    newViewer.scene.addObject(new HemisphereLight(0xffffff, 0x444444, 10), { addToRoot: true });
    newViewer
      .setEnvironmentMap('https://samples.threepipe.org/minimal/venice_sunset_1k.hdr')
      .catch((e) => log.warn('Could not load the environment of the 3D preview', e));
    setViewer(newViewer);

    return () => {
      setViewer(undefined);
      const renderer = newViewer.renderManager.webglRenderer;
      newViewer.dispose();
      // There can only be a few, and they would stay until they are garbage collected
      renderer.forceContextLoss();
      canvas.remove();
    };
  }, []);

  useEffect(() => {
    if (!viewer || !importedMesh) {
      return undefined;
    }

    let cancelled = false;
    let opened: ModelPreview | undefined;
    const open = async () => {
      viewer.assetManager.importer.loadingManager.setURLModifier((url) => {
        // Embedded textures have blob or data URLs
        if (isAbsolute(url) || /^(https?|blob|data|app):/.test(url)) {
          return url;
        }
        return `app://${dirname(importedMesh)}/${url}`;
      });
      const model = (await viewer.import(basename(importedMesh))) as unknown as Object3D;
      if (cancelled || !model?.isObject3D) {
        return;
      }
      const dark = isDarkTheme(containerRef.current);
      opened = new ModelPreview(model, {
        skeletonColor: dark ? '#4c90f0' : '#2d72d2',
        gridColor: dark ? '#404854' : '#c5cbd3',
      });
      viewer.scene.addObject(opened.stage);
      setPreview(opened);
    };
    open().catch((e: Error) => {
      if (!cancelled) {
        log.error('Could not preview model', e);
        showError(e.message);
      }
    });

    return () => {
      cancelled = true;
      setPreview(undefined);
      opened?.dispose();
      viewer.scene.disposeSceneModels();
    };
  }, [viewer, importedMesh]);

  return (
    <>
      <div className="canvas-container" ref={containerRef} />
      {viewer && preview && (preview.clips.length > 0 || preview.hasSkeleton) && (
        <ModelAnimationControls key={preview.stage.uuid} viewer={viewer} preview={preview} />
      )}
    </>
  );
}

export default PreviewPanel3D;
