// A minimal stand-in for React's hooks, so hooks and the app shell can be driven in plain
// Node tests: no renderer, no native modules. `createRuntime()` makes it the active one;
// `reactMock` (for vi.mock('react')) delegates to the active runtime.

type Slot = { current?: unknown; v?: unknown; d?: unknown[]; off?: (() => void) | void };

export interface Runtime {
  /** Runs `fn` as one render and then the effects it scheduled. */
  render<T>(fn: () => T): T;
  unmount(): void;
}

let active: ReturnType<typeof makeHooks>;

const changed = (a: unknown[] | undefined, b: unknown[] | undefined) =>
  !a || !b || a.length !== b.length || a.some((x, k) => !Object.is(b[k], x));

function makeHooks() {
  const slots: Slot[] = [];
  let i = 0;
  let work: Array<() => void> = [];
  const slot = () => (slots[i++] ??= {});
  const hooks = {
    useRef: (x: unknown) => {
      const s = slot();
      if (!('current' in s)) s.current = x;
      return s;
    },
    useState: (x: unknown) => {
      const s = slot();
      if (!('v' in s)) s.v = typeof x === 'function' ? (x as () => unknown)() : x;
      return [s.v, (v: unknown) => (s.v = typeof v === 'function' ? (v as (p: unknown) => unknown)(s.v) : v)];
    },
    useMemo: (fn: () => unknown, d: unknown[]) => {
      const s = slot();
      if (changed(s.d, d)) {
        s.d = d;
        s.v = fn();
      }
      return s.v;
    },
    useCallback: (fn: unknown, d: unknown[]) => hooks.useMemo(() => fn, d),
    useEffect: (fn: () => (() => void) | void, d: unknown[]) => {
      const s = slot();
      if (changed(s.d, d)) {
        s.d = d;
        work.push(() => {
          s.off?.();
          s.off = fn();
        });
      }
    },
  };
  const rt = {
    hooks,
    render<T>(fn: () => T): T {
      i = 0;
      const result = fn();
      const queue = work;
      work = [];
      queue.forEach((f) => f());
      return result;
    },
    unmount() {
      for (const s of slots) s.off?.();
    },
  };
  return rt;
}

export function createRuntime(): Runtime {
  active = makeHooks();
  return active;
}

const d = <K extends keyof ReturnType<typeof makeHooks>['hooks']>(k: K) =>
  ((...a: unknown[]) => (active.hooks[k] as (...x: unknown[]) => unknown)(...a));

const api = {
  useRef: d('useRef'),
  useState: d('useState'),
  useMemo: d('useMemo'),
  useCallback: d('useCallback'),
  useEffect: d('useEffect'),
  createContext: () => ({ Provider: 'Provider' }),
  createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
};

export const reactMock = { ...api, default: api, __esModule: true };

export const flush = async () => {
  for (let n = 0; n < 40; n++) await Promise.resolve();
};

export function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Finds the first element of this component type in a rendered tree and returns its props. */
export function findProps(node: any, type: string): any {
  if (!node || typeof node !== 'object') return undefined;
  if (node.type === type) return node.props ?? {};
  for (const ch of [node.children ?? [], node.props?.children ?? []].flat(Infinity)) {
    const r = findProps(ch, type);
    if (r) return r;
  }
  return undefined;
}
