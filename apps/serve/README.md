# desk-serve

Small per-user session server that "Dodaj serwer" (Zdalnie) installs on `user@host`
over the owner's own SSH, into `~/.desk-serve`, without sudo.

- Sessions are tmux sessions on the private socket `desk-serve`: they survive dropped
  connections and any number of clients can attach at once.
- Mac: Desk lists them over SSH and opens `ssh -t host tmux -L desk-serve attach-session -t =NAME`.
- Phone and browser: a WebSocket on `127.0.0.1` only (page at `/`, protocol at `/ws`,
  first frame `{"t":"auth","token":...}`), reached through an SSH tunnel so SSH supplies
  the encryption and the pinned host key. The token goes in the URL fragment, never in logs.
- Host key: read once, shown to the owner, pinned in Desk's own known_hosts and enforced
  with `StrictHostKeyChecking=yes`; a changed key blocks with `HOST_KEY_CHANGED`.

Build the binary for a platform, on that platform:

    cd apps/serve && cargo build --release
    cp target/release/desk-serve "$DESK_SERVE_ARTIFACTS/desk-serve-linux-x86_64"   # or -darwin-aarch64, ...

Desk looks for `desk-serve-<os>-<arch>` in `$DESK_SERVE_ARTIFACTS`, `<support dir>/serve/artifacts`
and next to the app. Tests: `cargo test` here (real tmux, loopback) and `cargo test serve::` in
`apps/desktop/src-tauri` (fake transport and a throwaway sshd on a high port).
