import { createProfileStore } from './headset-profile.js';
import { initComfort } from './comfort.js';
import { initLibrary } from './library.js';
import { initPlayer } from './player.js';
import { initSettings } from './settings.js';

export async function initLocalWorkspace({ store, t, toast, showScreen }) {
  const profiles = createProfileStore(store);
  await profiles.load();
  const comfort = initComfort({ store, toast, t });
  await comfort.ready();
  let player = null;
  let library = null;
  library = initLibrary({
    store, t, toast, showScreen,
    onOpen: (entry, file) => player?.open(entry, file),
    onClear: () => player?.clear(),
  });
  player = initPlayer({
    store, t, toast, showScreen, profileStore: profiles, comfort,
    updateEntry: (id, patch) => library.updateEntry(id, patch),
  });
  const settings = initSettings({
    store, t, toast, profileStore: profiles,
    onProfileChange: (profile) => player.setProfile(profile),
    getPlayerDiagnostics: () => player.getDiagnostics(),
    getLibraryCount: () => library.entries.length,
    clearLibrary: () => library.clearAll(),
    confirmVrEntry: () => comfort.requestVrEntry(),
  });
  await library.load();
  return {
    setActive(screen) {
      player.setActive(screen);
      if (screen === 'settings') settings.refresh();
    },
    openLibrary() { showScreen('library'); },
    getLibrary() { return library; },
    getSettings() { return settings; },
  };
}
