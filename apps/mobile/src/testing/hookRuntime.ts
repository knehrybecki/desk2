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
      const outer = active;
      active = rt;
      i = 0;
      const result = fn();
      const queue = work;
      work = [];
      queue.forEach((f) => f());
      active = outer;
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
  memo: (component: unknown) => component,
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

export interface Host { type: string; props: any; children: (Host | string)[] }

/** Draws the whole tree of an element down to the mocked parts of React Native. Each component keeps its own state by its place. */
export function mount(make: () => any) {
  const parts = new Map<string, Runtime>();
  const walk = (node: any, place: string, seen: Set<string>): (Host | string)[] => {
    if (node === null || node === undefined || typeof node === 'boolean') return [];
    if (Array.isArray(node)) return node.flatMap((n, k) => walk(n, `${place}/${n?.key ?? k}`, seen));
    if (typeof node !== 'object') return [String(node)];
    const props = { ...node.props, ...(node.children?.length && { children: node.children }) };
    if (typeof node.type === 'function') {
      const here = `${place}:${node.type.name}`;
      seen.add(here);
      if (!parts.has(here)) parts.set(here, makeHooks());
      return walk(parts.get(here)!.render(() => node.type(props)), here, seen);
    }
    const children = walk(props.children, `${place}.`, seen);
    // A fragment has no name of its own.
    return typeof node.type === 'string' ? [{ type: node.type, props, children }] : children;
  };
  const view = () => {
    const seen = new Set<string>();
    const tree = walk(make(), '', seen);
    for (const [place, part] of parts) if (!seen.has(place)) { part.unmount(); parts.delete(place); }
    return tree;
  };
  const flat = (nodes: (Host | string)[]): Host[] => nodes.flatMap((n) => (typeof n === 'string' ? [] : [n, ...flat(n.children)]));
  const words = (nodes: (Host | string)[]): string => nodes.map((n) => (typeof n === 'string' ? n : words(n.children))).join('');
  const all = (type: string) => flat(view()).filter((n) => n.type === type);
  return {
    all,
    /** What can be tapped, by the name that a screen reader says. */
    press: (label: string) => all('Pressable').find((n) => n.props.accessibilityLabel === label)?.props,
    labels: () => all('Pressable').map((n) => n.props.accessibilityLabel as string),
    texts: () => all('Text').map((n) => words([n])),
    unmount: () => { for (const part of parts.values()) part.unmount(); parts.clear(); },
  };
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
