// Who owns the microphone. Voice start/stop are global in the backend, so a call that hangs up must not
// stop a live session's mic (and the other way round): only the owner may stop it or consume its transcripts.
import type { MicOwner } from "@desk2/protocol";

export type MicOwnerId = MicOwner;

export interface MicGrant {
  owner: MicOwnerId;
  token: number;
}

export class MicLease {
  private holder: MicOwnerId | null = null;
  private holderToken: number | null = null;
  private backendCaptureId: number | null = null;
  private seq = 0;

  get owner(): MicOwnerId | null {
    return this.holder;
  }

  get captureId(): number | null {
    return this.backendCaptureId;
  }

  /** Takes the mic over (the latest user of the mic wins). */
  acquire(id: MicOwnerId, captureId?: number): MicGrant {
    const token = ++this.seq;
    this.holder = id;
    this.holderToken = token;
    this.backendCaptureId = captureId ?? null;
    return { owner: id, token };
  }

  /** Records the backend capture ID emitted on `voice://state` for the current owner grant. */
  bindCapture(id: MicOwnerId, captureId: number, token?: number): boolean {
    if (!this.holds(id, token)) return false;
    this.backendCaptureId = captureId;
    return true;
  }

  /** True when `id` (and matching token if given) owned the mic (and no longer does): only then may it stop the mic. */
  release(id: MicOwnerId, token?: number): boolean {
    if (!this.holds(id, token)) return false;
    this.holder = null;
    this.holderToken = null;
    this.backendCaptureId = null;
    return true;
  }

  holds(id: MicOwnerId, token?: number): boolean {
    if (this.holder !== id) return false;
    if (token !== undefined && this.holderToken !== token) return false;
    return true;
  }

  /** True when a transcript event may be routed to `id` (rejects displaced owners and mismatched capture IDs). */
  accepts(
    id: MicOwnerId,
    ev?: { owner?: MicOwnerId | null; captureId?: number | null },
    expectedCaptureId?: number | null,
  ): boolean {
    if (!this.holds(id)) return false;
    if (ev?.owner != null && ev.owner !== id) return false;
    const expected = expectedCaptureId ?? this.backendCaptureId;
    if (expected != null && ev?.captureId != null && ev.captureId !== expected) return false;
    return true;
  }
}

export const micLease = new MicLease();
