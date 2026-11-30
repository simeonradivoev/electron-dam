import { useState } from 'react';
import { SiEpicgames, SiHumblebundle, SiUnity } from 'react-icons/si';
import { LoginProvider } from 'shared/constants';

export const ProviderIcons: Record<LoginProvider, JSX.Element | undefined> = {
  humble: <SiHumblebundle />,
  fab: <SiEpicgames />,
  unity: <SiUnity />,
};

export const ProviderNames: Record<LoginProvider, string> = {
  humble: 'Humble Bundle',
  fab: 'Fab',
  unity: 'Unity Asset Store',
};

const RegisterBundleMethods = (): {
  showBundleInfo: boolean;
  setShowBundleInfo: (show: boolean) => void;
} => {
  const [showBundleInfo, setShowBundleInfo] = useState<boolean>(false);

  return { showBundleInfo, setShowBundleInfo };
};

export default RegisterBundleMethods;
