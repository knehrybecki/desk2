//! Custom workflows: the owner describes in words how sessions should work and
//! hand work to each other, an agent writes that down as a definition, and Desk
//! keeps to it. Design: docs/superpowers/specs/2026-12-22-wlasne-workflow-design.md
pub mod brief;
pub mod checks;
pub mod copies;
pub mod def;
pub mod guide;
pub mod host;
pub mod limits;
mod locks;
pub mod measure;
pub mod plans;
pub mod prompt;
pub mod run;
pub mod runner;
pub mod scripts;
pub mod store;
pub mod tools;
mod verify;

mod spent;
