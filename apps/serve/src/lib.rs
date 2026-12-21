//! Desk session server: tmux sessions that outlive every connection, visible
//! and typeable from several clients at once over a loopback WebSocket.
pub mod proto;
pub mod server;
pub mod store;
pub mod tmux;
