import { env as transformersEnv } from '@huggingface/transformers';
import { getAssetPath } from 'main/util';

export default function InitializeTransformersApi() {
  // Models ship with the rest of the assets, both in development and when packaged
  const modelsPath = getAssetPath('models');
  transformersEnv.cacheDir = modelsPath;
  transformersEnv.localModelPath = modelsPath;
  transformersEnv.allowRemoteModels = false;
}
