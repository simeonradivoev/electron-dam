import { useState } from 'react';
import { SiEpicgames, SiHumblebundle, SiItchdotio, SiUnity } from 'react-icons/si';
import { LoginProvider } from 'shared/constants';

export const ProviderIcons: Record<LoginProvider, JSX.Element | undefined> = {
  humble: <SiHumblebundle />,
  fab: <SiEpicgames />,
  unity: <SiUnity />,
  itch: <SiItchdotio />,
};

export const ProviderNames: Record<LoginProvider, string> = {
  humble: 'Humble Bundle',
  fab: 'Fab',
  unity: 'Unity Asset Store',
  itch: 'itch.io',
};

const RegisterBundleMethods = (): {
  showBundleInfo: boolean;
  setShowBundleInfo: (show: boolean) => void;
} => {
  const [showBundleInfo, setShowBundleInfo] = useState<boolean>(false);

  return { showBundleInfo, setShowBundleInfo };
};

export default RegisterBundleMethods;
