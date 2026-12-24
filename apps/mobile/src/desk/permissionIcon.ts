import { ICON } from './icons';

const PERMISSION_ICON: Record<string, string> = { yolo: ICON.shield, read: ICON.eye };
export const permissionIcon = (permission: string) => PERMISSION_ICON[permission] ?? ICON.shieldCheck;
