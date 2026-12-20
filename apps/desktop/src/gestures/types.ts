import type { Button } from "./clicks";
import type { Point, Rect } from "./shared";

/** Minimal shared types extracted from the 17.12 prototype's skipped bridge/cards/sfx/writing modules. */
export type Mode = "asleep" | "desk" | "overview";
export type App = { name: string; bundleId: string; path: string; iconPng: string; running: boolean };
export type MicState = "start" | "nasłuch" | "mówisz" | "transkrybuję" | "wyciszony" | "wyłączony" | "błąd";
export type MicLevel = { rms: number; floor: number; thr: number; muted: boolean; lipsGate: "open" | "closed" | "no-face" };
export type Lips = { faceVisible: boolean; moving: boolean; openness: number };

export interface PointerSink {
  cursor(): Promise<Point | null>;
  pointerMove(at: Point): Promise<void>;
  pointerButton(button: Button): Promise<void>;
  pointerScroll(dy: number, dx?: number): Promise<void>;
}

export const noopPointerSink: PointerSink = {
  cursor: () => Promise.resolve(null),
  pointerMove: () => Promise.resolve(),
  pointerButton: () => Promise.resolve(),
  pointerScroll: () => Promise.resolve(),
};

export interface CardLike {
  id: string;
  x: number;
  y: number;
}

export interface CardsAdapter {
  cardAt(target: Element | null): CardLike | undefined;
  focus(id: string): void;
  place(id: string, x: number, y: number): void;
}

export interface WritingAdapter {
  active: boolean;
  down(at: Point): void;
  move(at: Point): void;
  up(): void;
}

export interface DockAppsSink {
  appsList(): Promise<{ apps: App[] }>;
}

export const noopDockAppsSink: DockAppsSink = {
  appsList: () => Promise.resolve({ apps: [] }),
};

export type SfxFn = (name: "whoosh" | "tick" | "release", opt?: { pan?: number }) => void;

export const noopSfx: SfxFn = () => {};
export const noopResumeSfx = () => {};

export type { Rect };
