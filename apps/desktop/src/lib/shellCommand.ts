/**
 * Shell commands that only look at something. Agents without a tool for reading do it with `sed`, `cat` or `rg`:
 * such a step is told in words. Whatever does more, or cannot be told for sure, stays a command.
 */

export interface Look {
  kind: "read" | "search" | "list" | "git";
  target: string;
}

type Token = { word: string } | { op: string };

/** Output that is thrown away or goes where the rest goes. Every other redirect writes a file. */
const QUIET_REDIRECT = /^(?:\d?>\s*\/dev\/null|\d>&\d|&>\s*\/dev\/null)(?=[\s;|&)]|$)/;

/** Words and operators, without quotes; null when the command runs others inside or redirects to a file. */
function tokens(command: string): Token[] | null {
  const out: Token[] = [];
  let word: string | null = null;
  const end = () => {
    if (word !== null) out.push({ word });
    word = null;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "'") {
      const close = command.indexOf("'", i + 1);
      if (close < 0) return null;
      word = (word ?? "") + command.slice(i + 1, close);
      i = close;
    } else if (c === '"') {
      let text = "";
      for (i++; command[i] !== '"'; i++) {
        if (i >= command.length || command[i] === "`" || command.startsWith("$(", i)) return null;
        if (command[i] === "\\" && /["\\$`]/.test(command[i + 1] ?? "")) i++;
        text += command[i];
      }
      word = (word ?? "") + text;
    } else if (c === "\\") {
      i++;
      if (command[i] !== "\n") word = (word ?? "") + (command[i] ?? "");
    } else if (/\s/.test(c)) {
      end();
      if (c === "\n") out.push({ op: ";" });
    } else {
      const quiet = word === null && /[\d&>]/.test(c) ? QUIET_REDIRECT.exec(command.slice(i)) : null;
      const op = /^(?:&&|\|\||[;|])/.exec(command.slice(i, i + 2))?.[0];
      if (quiet) i += quiet[0].length - 1;
      else if (op) {
        end();
        out.push({ op });
        i += op.length - 1;
      } else if ("&<>()`".includes(c) || command.startsWith("$(", i)) return null;
      else word = (word ?? "") + c;
    }
  }
  end();
  return out;
}

/** The command itself, without the shell that some agents start it in: `/bin/zsh -lc 'pnpm test'`. */
export function plainCommand(command: string): string {
  const script = /^(?:\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?bin\/)?(?:ba|z|da)?sh\s+-\w*c\s+([\s\S]+)$/.exec(command.trim())?.[1];
  // A script is quoted: it can hold anything, but the words around it cannot.
  if (!script) return command;
  const quote = script[0];
  if (quote === "'" && script.endsWith("'")) {
    const inner = script.slice(1, -1).split("'\\''");
    if (inner.every((part) => !part.includes("'"))) return inner.join("'");
  }
  const words = tokens(script);
  return words?.length === 1 && "word" in words[0] ? words[0].word : command;
}

/** Options whose value is the next word, for the programs below. */
const VALUED: Record<string, RegExp> = {
  search: /^(?:-[ABCMTdefgjmrt]|--(?:glob|iglob|type|type-not|max-count|max-depth|regexp|file|sort|sortr|replace|context|after-context|before-context|max-columns|threads|encoding))$/,
  read: /^(?:-[nc]|--(?:lines|bytes|style|language|line-range|arg|argjson))$/,
  list: /^(?:-[ILd]|--(?:level|ignore-glob|sort|max-depth))$/,
};

/** The words that are no options and no values of them. */
function plain(words: string[], valued: RegExp): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    if (words[i] === "--") return [...out, ...words.slice(i + 1)];
    if (valued.test(words[i])) i++;
    else if (!/^-./.test(words[i])) out.push(words[i]);
  }
  return out;
}

const read = (files: string[]): Look[] => files.map((target) => ({ kind: "read", target }));
const SED_PRINT = /^(?:(?:\d+|\$|\/[^/]+\/)(?:,(?:\d+|\$|\/[^/]+\/))?p;?\s*)+$/;
const SYSTEM_BIN = /^\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?bin\/[^/]+$/;
const GIT_LOOKS = /^(?:status|diff|log|show|blame|ls-files|ls-tree|rev-parse|rev-list|describe|shortlog|merge-base|cat-file|name-rev)$/;
/** These look only when nothing follows but options. */
const GIT_LISTS = /^(?:branch|tag|remote)$/;

/** What one program of the command looks at, nothing for one that only helps others, null for all the rest. */
function programLooks([path = "", ...args]: string[], piped: boolean): Look[] | null {
  // `./cat` can be any program, only the folders of the system hold the ones meant here.
  if (path.includes("/") && !SYSTEM_BIN.test(path)) return null;
  const name = path.split("/").pop()!;
  const has = (option: RegExp) => args.some((arg) => option.test(arg));
  switch (name) {
    case "cd": case "pwd": case "echo": case "printf": case "true": case "which": case "test": case "[":
      return [];
    case "sort": case "uniq": case "cut": case "tr": case "column":
      // The second file of `uniq` is the one it writes.
      if (name === "uniq" && args.some((arg) => !arg.startsWith("-") || arg === "-")) return null;
      return piped && !(name === "sort" && has(/^(?:-[^-]*o|--(?:o|c))/)) ? [] : null;
    case "cat": case "bat": case "nl": case "head": case "tail": case "wc": case "file": case "stat": case "less":
      if (name === "bat" ? has(/^--pager/) : name === "less" ? has(/^(?:\+|-[^-]*[oO]|--(?:log|LOG))/) : name === "file" && has(/^(?:-[^-]*C|--c)/)) return null;
      return read(plain(args, VALUED.read));
    case "jq":
      return read(plain(args, VALUED.read).slice(1));
    case "sed": {
      const [script = "", ...files] = plain(args, /^$/);
      return has(/^(?:-n|--quiet)$/) && !has(/^(?:-\w*[ief]|--(?:in-place|expression|file))/) && SED_PRINT.test(script) ? read(files) : null;
    }
    case "rg": case "grep": case "egrep": case "fgrep": case "ag": {
      if (has(/^--(?:pre|hostname-bin|pager)(?:=|$)/)) return null;
      const words = plain(args, VALUED.search);
      if (has(/^--files$/)) return [{ kind: "list", target: words[0] ?? "" }];
      const given = args.findIndex((arg) => /^(?:-e|--regexp)$/.test(arg));
      return piped ? [] : [{ kind: "search", target: (given >= 0 ? args[given + 1] : words[0]) ?? "" }];
    }
    case "find": {
      if (has(/^-(?:exec|execdir|ok|okdir|delete|fprint|fprintf|fprint0|fls)$/)) return null;
      const by = args.findIndex((arg) => /^-(?:i?name|i?path|i?regex)$/.test(arg));
      return [by >= 0 ? { kind: "search", target: args[by + 1] ?? "" } : { kind: "list", target: args[0] ?? "" }];
    }
    case "fd":
      return has(/^(?:-[^-]*[xX]|--exec)/) ? null : [{ kind: "search", target: plain(args, VALUED.list)[0] ?? "" }];
    case "ls": case "eza": case "tree": case "du":
      return name === "tree" && has(/^(?:-[^-]*o|--output)/) ? null : [{ kind: "list", target: plain(args, VALUED.list)[0] ?? "" }];
    case "git": {
      let i = 0;
      while (args[i] === "--no-pager" || args[i] === "-C") i += args[i] === "-C" ? 2 : 1;
      const [command = "", ...rest] = args.slice(i);
      if (rest.some((arg) => /^--(?:ou|ext)/.test(arg))) return null; // git also takes the beginning of an option
      if (command === "grep" && rest.some((arg) => /^(?:-[^-]*O|--op)/.test(arg))) return null;
      if (command === "grep") return [{ kind: "search", target: plain(rest, VALUED.search)[0] ?? "" }];
      const lists = GIT_LISTS.test(command) ? rest.every((arg) => /^-(?:-?(?:a|r|v|vv|l|all|list|remotes|verbose|show-current))$/.test(arg))
        : /^(?:stash|worktree)$/.test(command) && rest[0] === "list";
      return lists || GIT_LOOKS.test(command) ? [{ kind: "git", target: ["git", command, ...rest].join(" ") }] : null;
    }
    default:
      return null;
  }
}

/** What a command looks at; null when it does anything else, or when that cannot be told. */
export function commandLooks(command: string): Look[] | null {
  const parts = tokens(plainCommand(command));
  if (!parts) return null;
  const looks: Look[] = [];
  let words: string[] = [];
  let piped = false;
  for (const part of [...parts, { op: ";" }]) {
    if ("word" in part) {
      words.push(part.word);
      continue;
    }
    if (words.length) {
      const found = programLooks(words, piped);
      if (!found) return null;
      looks.push(...found);
    }
    words = [];
    piped = part.op === "|";
  }
  return looks.length ? looks : null;
}
