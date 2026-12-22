import { describe, expect, it } from "vitest";
import { commandLooks, plainCommand } from "./shellCommand";

const looks = (command: string) => commandLooks(command)?.map(({ kind, target }) => `${kind} ${target}`) ?? null;

describe("the command without the shell around it", () => {
  it("takes the script out of its quotes", () => {
    expect(plainCommand("/bin/zsh -lc 'pnpm test'")).toBe("pnpm test");
    expect(plainCommand(`bash -c "rg \\"a b\\" src"`)).toBe('rg "a b" src');
    expect(plainCommand(`/bin/zsh -lc 'echo '\\''hej'\\'' > a.txt && ls'`)).toBe("echo 'hej' > a.txt && ls");
    expect(plainCommand("/bin/bash -lc ls")).toBe("ls");
  });
  it("leaves everything else as it is", () => {
    for (const command of ["pnpm test", "sh -c 'x' second", "sh build.sh", "/bin/zsh -lc 'a' && rm 'b'"]) expect(plainCommand(command)).toBe(command);
  });
});

describe("commands that only look", () => {
  it("reads files", () => {
    expect(looks("sed -n '1,200p' src/queue.ts")).toEqual(["read src/queue.ts"]);
    expect(looks("cat a.ts b.ts")).toEqual(["read a.ts", "read b.ts"]);
    expect(looks("head -n 40 'My file.md' 2>/dev/null")).toEqual(["read My file.md"]);
    expect(looks("/bin/zsh -lc \"nl -ba src/a.ts | sed -n '10,40p'\"")).toEqual(["read src/a.ts"]);
    expect(looks("cd apps && cat package.json | jq .scripts; echo done")).toEqual(["read package.json"]);
  });
  it("searches, lists and asks git", () => {
    expect(looks("rg -n --glob '*.ts' -C 2 'queue.add' src | head -20")).toEqual(["search queue.add"]);
    expect(looks("grep -rn -e foo src")).toEqual(["search foo"]);
    expect(looks("rg --files src")).toEqual(["list src"]);
    expect(looks("find . -name '*.test.ts' -not -path '*/node_modules/*'")).toEqual(["search *.test.ts"]);
    expect(looks("ls -la src || true")).toEqual(["list src"]);
    expect(looks("git --no-pager diff --stat\ngit log --oneline -5")).toEqual(["git git diff --stat", "git git log --oneline -5"]);
    expect(looks("git branch --show-current")).toEqual(["git git branch --show-current"]);
  });
  it("is never sure about a command that could do more", () => {
    for (const command of [
      "pnpm test", "rm -rf build", "cat a.ts > b.ts", "cat a >> b", "sed -i '' 's/a/b/' a.ts", "sed -n 's/a/b/w out.txt' a.ts", "sed 's/a/b/' a.ts",
      "find . -name '*.log' -delete", "find . -exec rm {} ;", "fd log -x rm", "rg --pre ./run.sh foo", "cat $(ls)", "cat `ls`", "cat a | xargs rm",
      "cat a | tee b", "cat a & rm b", "ls && rm a", "ls\nrm a", "git checkout main", "git branch new", "git diff --output=a.txt", "git -c core.pager=./x log",
      "PAGER=./x git log", "sort a -o b", "cat a | sort -o b", "(cd a; rm b)", "awk '{print}' a", "cat 'a", "echo hej", "", "cat <(rm a)", "tree -o out.txt",
      "./cat a", "/tmp/rg foo", "/tmp/zsh -c 'ls'", "fd -Hx rm", "fd --exec=rm log", "rg --hostname-bin=./x foo", "rg --pre=./x foo", "git grep -O./x foo", "git grep --open-files-in-pager=./x foo",
      "git diff --outp=a.txt", "cat a | sort --compress-program=./x", "cat a | uniq - out.txt", "bat --pager=./x a", "less -oout.txt a", "less '+!rm a' b", "file -C -m a",
    ])
      expect(looks(command), command).toBeNull();
  });
});
