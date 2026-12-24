import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { fileName } from './pictures';

/**
 * Gives a picture to the sheet of the phone, where it can be saved or sent on. The other app may still read the file after
 * the sheet has closed, so it goes away only before the next one.
 */
export async function sharePicture(jpeg: string, name: string): Promise<void> {
  const folder = new Directory(Paths.cache, 'shared');
  if (folder.exists) folder.delete();
  folder.create();
  const file = new File(folder, fileName(name));
  file.create();
  await file.write(jpeg, { encoding: 'base64' });
  await Sharing.shareAsync(file.uri, { mimeType: 'image/jpeg', UTI: 'public.jpeg' });
}
