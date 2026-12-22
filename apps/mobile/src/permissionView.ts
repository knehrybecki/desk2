import type { RemotePermissionRequest } from '@desk2/protocol';
import { APPROVAL_NOTIFICATION_TTL_SEC } from './approvalNotifications';

/** What the phone may show about one real permission request: only what the desktop sent. */
export interface PermissionView {
  tool: string | null;
  /** The arguments, one `key: value` per line; empty when unknown. */
  inputLines: string[];
  /** The hook's own message, if it had one. */
  message: string | null;
  /** One line for a card: the tool and its first argument, else the message. */
  headline: string;
  /** Everything known, for the detail view. */
  full: string;
}

export type ApprovalBlock = 'missing' | 'truncated' | 'stale';

const clean = (v: string | null | undefined): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  return t ? t : null;
};

export function describePermission(req: RemotePermissionRequest): PermissionView {
  const tool = clean(req.tool);
  const input = clean(req.input);
  const message = clean(req.message);
  const inputLines = input ? input.split('\n').filter((l) => l.trim()) : [];
  const headline = tool
    ? inputLines.length > 0
      ? `${tool} · ${inputLines[0]}`
      : tool
    : (message ?? '');
  const full = [tool, ...inputLines].filter(Boolean).join('\n') || (message ?? '');
  return { tool, inputLines, message, headline, full };
}

/**
 * Why approving this real request must be refused: the desktop sent nothing to say what
 * would run (`missing`), cut its arguments short (`truncated`), or the request is older than the approval window (`stale`).
 * Rejecting is always allowed.
 */
export function approvalBlock(
  req: RemotePermissionRequest,
  nowSec: number,
  ttlSec: number = APPROVAL_NOTIFICATION_TTL_SEC
): ApprovalBlock | null {
  const v = describePermission(req);
  if (!v.tool && v.inputLines.length === 0 && !v.message) return 'missing';
  if (req.inputTruncated) return 'truncated';
  if (req.expiresAt ? nowSec >= req.expiresAt : nowSec - req.ts > ttlSec) return 'stale';
  return null;
}
