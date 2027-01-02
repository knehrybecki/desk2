import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import type { PhoneFileSource } from './upload';

export type Pick = 'photo' | 'camera' | 'document';

/** Null when the user gave up; `denied` when the camera is not allowed. */
export async function pickFile(kind: Pick): Promise<PhoneFileSource | null | 'denied'> {
  let uri: string;
  let name: string | null | undefined;
  if (kind === 'document') {
    const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    if (picked.canceled) return null;
    ({ uri, name } = picked.assets[0]);
  } else {
    if (kind === 'camera' && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return 'denied';
    // Below 1 the picker writes a JPEG, which every agent can read; an iPhone keeps HEIC otherwise.
    const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.85, exif: false };
    const picked = await (kind === 'camera' ? ImagePicker.launchCameraAsync(options) : ImagePicker.launchImageLibraryAsync(options));
    if (picked.canceled) return null;
    uri = picked.assets[0].uri;
    name = picked.assets[0].fileName?.replace(/\.(heic|heif)$/i, '.jpg');
  }
  const file = new File(uri);
  const handle = file.open();
  const called = name || uri.split('/').pop() || 'plik';
  return {
    name: called,
    uri,
    ...((kind !== 'document' || /\.(jpe?g|png|webp|gif)$/i.test(called)) && { image: uri }),
    size: file.size ?? handle.size ?? 0,
    read: (length) => handle.readBytes(length),
    close: () => handle.close(),
  };
}
