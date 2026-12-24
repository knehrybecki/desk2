type Get = (url: string, options?: unknown) => Promise<{ ok: boolean; status: number; headers: { get: (name: string) => string | null }; text: () => Promise<string> }>;
export function verifyPolicy(lang: 'pl' | 'en', page: string): void;
export function verifyPolicies(urls?: Record<string, string>, get?: Get): Promise<void>;
