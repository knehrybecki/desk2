import { useEffect, useMemo, useReducer, useRef, type ReactNode } from "react";
import { parseTemplate, templateOf, type DcNode } from "./parse";
import { renderTemplate, type Tr, type Vals } from "./render";

/**
 * Same contract as the mockup runtime's DCLogic: `props`, `state`, `setState` (object or updater;
 * returning null cancels) and `renderVals()` that feeds the template. State updates are applied
 * immediately so code can read `this.state` right after `setState`.
 */
export class DCLogic<P = Record<string, any>, S = Record<string, any>> {
  props: P;
  state: S = {} as S;
  /** Set by the host; schedules a React render. */
  _flush: () => void = () => {};
  constructor(props: P) {
    this.props = props;
  }
  setState(u: Partial<S> | ((s: S, p: P) => Partial<S> | null) | null): void {
    const v = typeof u === "function" ? u(this.state, this.props) : u;
    if (!v) return;
    this.state = Object.assign({}, this.state, v);
    this._flush();
  }
  renderVals(): Vals {
    return {};
  }
  /** Translates a Polish literal (the key of the text dictionary) and fills `{name}` slots. */
  tr(text: string, vars?: Record<string, string | number>): string {
    const f = (this.props as { tr?: (s: string) => string }).tr;
    const out = f ? f(text) : text;
    return vars ? out.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] !== undefined ? String(vars[k]) : m)) : out;
  }
  componentDidMount?(): void;
  componentDidUpdate?(prev: P): void;
  componentWillUnmount?(): void;
}

const cache = new Map<string, DcNode[]>();
export function compile(template: string): DcNode[] {
  let n = cache.get(template);
  if (!n) {
    n = parseTemplate(template.includes("<x-dc>") ? templateOf(template) : template);
    cache.set(template, n);
  }
  return n;
}

/** Renders a mockup template driven by a DCLogic class. */
export function DcView<P extends Record<string, any>>({
  template,
  logic,
  props,
  tr,
}: {
  template: string;
  logic: new (p: P) => DCLogic<P, any>;
  props: P;
  tr?: Tr;
}): ReactNode {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const nodes = useMemo(() => compile(template), [template]);
  const inst = useRef<DCLogic<P, any> | null>(null);
  const prev = useRef<P | null>(null);
  if (!inst.current) {
    inst.current = new logic(props);
    inst.current._flush = () => bump();
  }
  const c = inst.current;
  c.props = props;
  useEffect(() => {
    let alive = true;
    c._flush = () => {
      if (alive) bump();
    };
    c.componentDidMount?.();
    return () => {
      alive = false;
      c.componentWillUnmount?.();
    };
  }, [c]);
  useEffect(() => {
    if (prev.current) c.componentDidUpdate?.(prev.current);
    prev.current = props;
  });
  return renderTemplate(nodes, c.renderVals(), tr);
}
