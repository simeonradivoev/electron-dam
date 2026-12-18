import ElectronStore from 'electron-store';
import { LoginProvider, MainIpcGetter, StoreSchema } from 'shared/constants';
import InstallFabImporter from './bundles/fab-importer';
import InstallHumbleImporter from './bundles/humble-importer';
import InstallItchImporter from './bundles/itch-importer';
import InstallUnityImporter from './bundles/unity-importer';

export default function InitializeAccounts(
  store: ElectronStore<StoreSchema>,
  database: Loki,
  api: MainIpcGetter,
) {
  const importers: Record<LoginProvider, BundleImporter> = {
    humble: InstallHumbleImporter(store, database),
    fab: InstallFabImporter(store, database),
    unity: InstallUnityImporter(store, database),
    itch: InstallItchImporter(store, database),
  };

  api.checkLogin = async (provider) => importers[provider].isLoggedIn();
  api.logout = async (provider) => importers[provider].logout();
  api.login = async (provider, credentials) => importers[provider].login(credentials);

  return importers;
}
