import { useState } from 'react';
import { Linking, Platform } from 'react-native';
import app from '../../app.json';
import { channelOf, checkUpdate, storeLinks, type NewVersion } from '../appUpdate';
import { Card, Row } from '../desk/ui';
import type { Words } from '../desk/words';

const channel = channelOf(process.env.EXPO_PUBLIC_DESK_CHANNEL, Platform.OS);

/** The version of the app and the way to a newer one: the store, or the file from GitHub. */
export function UpdateRow({ w, onPress }: { w: Words; onPress?: () => void }) {
  const [found, setFound] = useState<NewVersion | null>(null);
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (channel !== 'apk') {
      const [store, page] = storeLinks(channel);
      await Linking.openURL(store).catch(() => Linking.openURL(page));
      return;
    }
    if (found) return void (await Linking.openURL(found.url));
    setSaid(w.updateChecking);
    const next = await checkUpdate(app.expo.version);
    setFound(next);
    setSaid(next ? w.updateFound(next.version) : w.updateNone);
  };
  const press = () => {
    if (busy) return;
    setBusy(true);
    run().catch(() => setSaid(w.updateFailed)).finally(() => setBusy(false));
  };

  const note = said || (channel === 'apk' ? w.version(app.expo.version) : w.updateInStore(app.expo.version, channel === 'play' ? 'Google Play' : 'TestFlight'));
  return <Card><Row title={found ? w.updateDownload : w.updateCheck} note={note} onPress={onPress ?? press} /></Card>;
}
