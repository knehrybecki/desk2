import type { PhoneAction } from '@desk2/protocol';
import { toBase64 } from './logic';

export const MAX_UPLOAD = 40 * 1024 * 1024;
/** With base64 and JSON around it this stays well under the 1 MiB of one request. */
const PIECE = 480 * 1024;

export interface PhoneFileSource {
  name: string; size: number; read: (length: number) => Promise<Uint8Array>; close: () => void;
  /** Where the picture lies on the phone, to show it small; missing: not a picture. */
  image?: string;
  /** Original local URI on the phone, used to persist a durable copy when queuing offline. */
  uri?: string;
}

/** Sends a file piece by piece and returns where it is on the computer. */
export async function upload(act: <R>(action: PhoneAction) => Promise<R>, id: string, file: PhoneFileSource): Promise<string> {
  try {
    let offset = 0;
    let path = '';
    do {
      const piece = await file.read(PIECE);
      if (!piece.length && offset > 0) break;
      ({ path } = await act<{ path: string }>({ kind: 'upload', id, name: file.name, offset, data: toBase64(piece) }));
      offset += piece.length;
      if (!piece.length) break;
    } while (offset < file.size);
    return path;
  } finally {
    file.close();
  }
}
