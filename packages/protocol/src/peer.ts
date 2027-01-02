// The agreement between two Desks: this computer asks (the "other computer" of the person's Mac) and the one with the
// agents answers. The Rust side is `apps/desktop/src-tauri/src/peer/mod.rs`. A phone has its own list, `PhoneAction`.

import type { AgentInfo, Layout, Notice, NoticeView, Project, SessionInfo, SessionState } from "./index";

/** Raised when an older Desk could no longer be understood. `PeerInfo.oldest` says which one still can. */
export const PEER_PROTOCOL = 1;

/** What a Desk can do for another computer. A screen shows only what is on the list of both. */
export const PEER_SKILLS = ["board", "chat", "wait", "keys", "consents", "files", "notices", "talks"] as const;
export type PeerSkill = (typeof PEER_SKILLS)[number];

/** Beside `version` in what `computer` answers. Without them it is a Desk from before this agreement. */
export interface PeerInfo { protocol: number; oldest: number; can: string[] }

/** A paired device is a phone unless it says otherwise. */
export type DeviceKind = "phone" | "computer";

/** All that another computer can ever be given. */
export interface PeerRights { sessions: boolean; approvals: boolean; files: boolean }

/** The question on the computer that is to work: `signs` stand on both screens. */
export interface PeerLinkAsk { id: string; name: string; os: "macos" | "windows" | "linux"; signs: string; /** Unix seconds. */ until: number }

/** A setting of a conversation. `perm` needs the right to give consents, the rest the one to sessions. */
export const PEER_SETTINGS = ["modelIdx", "acpModel", "effort", "perm", "selectedModel", "autoModel", "managerMode", "account", "fastMode", "ultracode"] as const;

/** `after` of a last `board`: the screen there no longer shows this computer. Answered at once, with nothing new. */
export const PEER_AWAY = "away";

export type PeerAsk =
  /** Answers `PeerBoard`, or `{ rev, same: true }`. `wait`: how many seconds it may hold the answer until something changes. */
  | { kind: "board"; after?: string | null; wait?: number }
  /** Answers `PeerNotices`, or `{ rev, same: true }`. */
  | { kind: "notices"; after?: string | null; wait?: number; /** Also those of Rozmowy. An older Desk does not know the word and tells only of sessions. */ talks?: true }
  | { kind: "noticeAnswer"; id: string; allow?: boolean; text?: string }
  | { kind: "noticeSeen"; chat: string }
  /**
   * The conversations that are on the screen, all in one request. Answers `{ chats: PeerChat[] }` with those that changed.
   * `have`: the turns that this side keeps, by `revs`. A newer request of the same computer ends the one before.
   */
  | { kind: "chats"; want: { slug: string; after?: string | null; have?: string[] }[]; wait?: number }
  /** Turns from before the one with this id. Answers `PeerOlder`. */
  | { kind: "older"; slug: string; before: string }
  /** `key`: this one message. Asked again with the same key it is not sent again. */
  | { kind: "say"; key: string; slug: string; text: string; files?: string[] }
  | { kind: "interrupt"; slug: string }
  /** To exactly the request `request`; a late one is refused. Whether an option was held down Desk itself adds. */
  | { kind: "answer"; slug: string; request: string; allow: boolean; always?: boolean; answers?: Record<string, string> }
  | { kind: "configure"; slug: string; change: Record<string, unknown> }
  | { kind: "queue"; slug: string; id: string; mode: "now" | "during" | "after" | "later" | "send" | "remove" }
  /** Models, agents and accounts of that computer. Answers `PeerCatalog`. */
  | { kind: "catalog" }
  /** Answers `{ slug }`: a new chat. The same key opens nothing twice. Its first task goes as a `say`. */
  | { kind: "open"; key: string; project: string; agent: string; branch?: string; account?: string }
  | { kind: "close"; slug: string }
  /**
   * The list of Rozmowy, only from a Desk with the skill "talks". Answers `PeerTalks`, or `{ rev, same: true }`. The
   * `slug` of a row takes the place of the one of a session in `chats`, `older`, `say`, `interrupt`, `answer`,
   * `configure`, `queue` and `picture`.
   */
  | { kind: "talks"; after?: string | null; wait?: number }
  /** Answers `{ slug }`: an empty conversation without a project. The same key makes nothing twice. */
  | { kind: "newTalk"; key: string }
  | PeerTalkAsk
  /** As the phone: pieces of a file and of a picture. */
  | { kind: "upload"; id: string; name: string; offset: number; data: string }
  /** Tworzy lokalny sekret na komputerze (wartość nie wraca do telefonu ani historii). */
  | { kind: "secret_create"; label: string; value: string; conversationId?: string }
  | { kind: "secret_revoke"; id: string }
  | { kind: "picture"; slug: string; path: string; width: number; offset: number };

/**
 * `open` answers `{ slug }`: one known only from its transcript goes on in a chat, with a slug of its own. `remove` can be
 * taken back with `restore`. `discard` ends one only when nothing was ever said in it. `move`: to a project of that Desk;
 * null: to the clean folder.
 */
export type PeerTalkAsk = { kind: "talk"; slug: string } & ({ act: "open" | "remove" | "restore" | "discard" } | { act: "move"; project: string | null });

/** A conversation of Rozmowy in the list, newest first. Temporary ones and those of bots are not in it. */
export interface PeerTalk {
  slug: string; title: string; projectName: string;
  /** Last message, Unix ms. */
  at: number;
  /** Whose face it has. */
  agent?: string;
  preview?: string; byMe?: boolean;
  /** As `ConversationState` of the window. */
  status: "waiting" | "working" | "background" | "wakes" | "error" | ""; unread: boolean; now?: string; wakesAt?: number;
  screenLive?: boolean; liveCommand?: string; liveDurationMs?: number; liveActions?: number;
}
/**
 * `rows`: all of them, or with `part` only those that changed since `after`. `order` is left out while it is the same.
 * `cut`: so many older ones did not fit.
 */
export type PeerTalks = { rev: string; same: true } | { rev: string; same?: undefined; rows: PeerTalk[]; part?: true; order?: string[]; cut: number };

/** What the list of Sesje is drawn from, by the computer that has it. No accounts of others, no commands, no keys. */
export interface PeerBoard {
  rev: string;
  /** What the computer that asks may do now; a change comes as a new board. */
  rights?: PeerRights;
  /** Desk there has just started and still brings its sessions back. */
  restoring?: boolean;
  home: string;
  owner: string;
  projects: Project[];
  sessions: SessionInfo[];
  hidden: SessionInfo[];
  states: SessionState[];
  branches: [path: string, branch: string | null][];
  dirty: [path: string, count: number | null][];
  missing: [path: string, project: string | null][];
  layout: Partial<Layout>;
  agents: Pick<AgentInfo, "id" | "name" | "installed" | "command" | "acp" | "acpModes" | "brake">[];
  /** Per session: its chat as the list shows it (`SessionThreadOverride`), what it asks, and whether the tile is a terminal. */
  chats: PeerTile[];
}
/** `name`: what its chat is called there, also when nobody has opened it since that Desk started. */
export interface PeerTile { slug: string; view: "chat" | "term"; name?: string; look?: Record<string, unknown>; asks?: { id: string; tool: string; summary: string } }

export type PeerNotices = { rev: string; same: true } | { rev: string; same?: undefined; working: number; rows: Notice[]; dots: NoticeView["dots"] };

/** `meta`, `chat`, `turns` and `queue` have the shapes of the window (`Thread`, `QueuedMessage`): the same chat draws them. */
export type PeerChat =
  /** The session is open as a terminal there, or it is not there any more. */
  | { slug: string; terminal: true }
  | {
    slug: string; rev: string; terminal?: undefined;
    meta: Record<string, unknown>; chat: Record<string, unknown>;
    /** Only those that were not in `have`; `revs` says how all of them follow each other. */
    turns: { rev: string; turn: Record<string, unknown> }[]; revs: string[];
    /** There are older ones: ask with `older`. */
    cut: boolean;
    queue: Record<string, unknown>[];
  };

export interface PeerOlder { turns: { rev: string; turn: Record<string, unknown> }[]; cut: boolean }

export interface PeerCatalog { catalog: unknown; agents: PeerBoard["agents"]; accounts: { id: string; agent: string; name: string; isDefault: boolean; builtin: boolean }[] }

/** A computer that this one works with, as this one keeps it. */
export interface PeerComputer {
  id: string; name: string; os: "macos" | "windows" | "linux";
  version: string | null;
  /** Unix seconds; 0: never. */
  lastSeen: number;
}
export interface PeerRoute { kind: "lan" | "direct" | "relay"; latencyMs: number }

/** Why a request to the other computer failed. `offline`: whether it got there is not known. */
export interface PeerFault { code: "offline" | "old" | "newer" | "unauthorized" | "forbidden" | "locked" | "stale" | "action" | "busy" | "too_large" | "bad_request" | string; message: string }
