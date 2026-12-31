use super::*;
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};

struct Fake {
    granted: AtomicBool,
    captures: AtomicUsize,
    writes: AtomicUsize,
}
impl Default for Fake {
    fn default() -> Self {
        Self {
            granted: AtomicBool::new(true),
            captures: AtomicUsize::new(0),
            writes: AtomicUsize::new(0),
        }
    }
}
impl Backend for Fake {
    fn permissions(&self) -> Permissions {
        Permissions {
            supported: true,
            accessibility: self.granted.load(Ordering::SeqCst),
            screen_recording: false,
        }
    }
    fn target(&self, app: &str) -> Result<Target, String> {
        Ok(Target {
            app: app.into(),
            name: "Notatnik testowy".into(),
            pid: 123,
        })
    }
    fn observe(
        &self,
        _: &Target,
        _: bool,
        check: &dyn Fn() -> Result<(), String>,
    ) -> Result<(Vec<Element>, Option<String>), String> {
        check()?;
        self.captures.fetch_add(1, Ordering::SeqCst);
        Ok((
            vec![Element {
                id: "0.1".into(),
                role: "AXButton".into(),
                title: "Nowa notatka".into(),
                x: 10.,
                y: 10.,
                w: 20.,
                h: 20.,
            }],
            None,
        ))
    }
    fn act(&self, _: &Plan, check: &dyn Fn() -> Result<(), String>) -> Result<Value, String> {
        check()?;
        self.writes.fetch_add(1, Ordering::SeqCst);
        Ok(json!({"ok":true}))
    }
}
fn observe() -> Action {
    Action::Observe {
        app: "test.notes".into(),
        screenshot: false,
    }
}
fn approve(c: &Arc<Controller>, allow: bool, remember: bool) -> std::thread::JoinHandle<()> {
    let c = c.clone();
    std::thread::spawn(move || {
        let until = Instant::now() + Duration::from_secs(3);
        loop {
            if let Some(p) = c.status().pending.first() {
                c.answer(&p.id, allow, remember).unwrap();
                return;
            }
            assert!(Instant::now() < until, "no pending human approval");
            std::thread::sleep(Duration::from_millis(1));
        }
    })
}
#[test]
fn disabled_permission_or_denial_never_observes_or_acts() {
    let c = Arc::new(Controller::default());
    let f = Fake::default();
    assert!(c.call("chat", observe(), &f, &|| true).is_err());
    c.configure(true, true);
    f.granted.store(false, Ordering::SeqCst);
    assert!(c.call("chat", observe(), &f, &|| true).is_err());
    f.granted.store(true, Ordering::SeqCst);
    assert!(
        c.call(
            "chat",
            Action::Observe {
                app: "test.notes".into(),
                screenshot: true
            },
            &f,
            &|| true
        )
        .is_err()
    );
    let a = approve(&c, false, false);
    assert!(c.call("chat", observe(), &f, &|| true).is_err());
    a.join().unwrap();
    assert_eq!(f.captures.load(Ordering::SeqCst), 0);
    assert_eq!(f.writes.load(Ordering::SeqCst), 0);
}
#[test]
fn approval_is_bound_to_actor_app_element_and_one_action() {
    let c = Arc::new(Controller::default());
    c.configure(true, false);
    let f = Fake::default();
    let a = approve(&c, true, true);
    let r = c.call("chat", observe(), &f, &|| true).unwrap();
    a.join().unwrap();
    let id = r["observation"].as_str().unwrap().to_string();
    let click = Action::Click {
        observation: id.clone(),
        element: "0.1".into(),
    };
    assert!(c.call("bot", click.clone(), &f, &|| true).is_err());
    let a = approve(&c, false, false);
    assert!(c.call("chat", click.clone(), &f, &|| true).is_err());
    a.join().unwrap();
    assert_eq!(f.writes.load(Ordering::SeqCst), 0);
    let a = approve(&c, true, false);
    assert!(c.call("chat", click.clone(), &f, &|| true).is_ok());
    a.join().unwrap();
    assert!(c.call("chat", click, &f, &|| true).is_err());
    // The app grant covers another read, not a click or another agent.
    assert!(c.call("chat", observe(), &f, &|| true).is_ok());
    assert_eq!(f.writes.load(Ordering::SeqCst), 1);
}
#[test]
fn pause_revokes_pending_requests_observations_and_app_grants() {
    let c = Arc::new(Controller::default());
    c.configure(true, true);
    let f = Arc::new(Fake::default());
    let worker = {
        let c = c.clone();
        let f = f.clone();
        std::thread::spawn(move || c.call("voice", observe(), &*f, &|| true))
    };
    let until = Instant::now() + Duration::from_secs(3);
    while c.status().pending.is_empty() {
        assert!(Instant::now() < until);
        std::thread::sleep(Duration::from_millis(1));
    }
    let id = c.status().pending[0].id.clone();
    c.pause();
    assert!(worker.join().unwrap().is_err());
    assert!(c.answer(&id, true, false).is_err());
    assert!(c.call("voice", observe(), &*f, &|| true).is_err());
    assert_eq!(f.captures.load(Ordering::SeqCst), 0);
    c.resume();
    let a = approve(&c, true, false);
    assert!(c.call("voice", observe(), &*f, &|| true).is_ok());
    a.join().unwrap();
}
/// Runs one action and notes at each step whether moving the mouse would pause it.
struct Watched {
    fake: Fake,
    controller: Arc<Controller>,
    acting_during_act: AtomicBool,
}
impl Backend for Watched {
    fn permissions(&self) -> Permissions {
        self.fake.permissions()
    }
    fn target(&self, app: &str) -> Result<Target, String> {
        self.fake.target(app)
    }
    fn observe(
        &self,
        target: &Target,
        screenshot: bool,
        check: &dyn Fn() -> Result<(), String>,
    ) -> Result<(Vec<Element>, Option<String>), String> {
        self.fake.observe(target, screenshot, check)
    }
    fn act(&self, plan: &Plan, check: &dyn Fn() -> Result<(), String>) -> Result<Value, String> {
        self.acting_during_act.store(self.controller.acting(), Ordering::SeqCst);
        self.fake.act(plan, check)
    }
}
#[test]
fn the_persons_mouse_interrupts_a_running_action_but_not_the_way_to_the_consent_button() {
    let c = Arc::new(Controller::default());
    c.configure(true, true);
    // Nothing runs: the person simply uses the Mac.
    assert!(!c.acting());
    let backend = Arc::new(Watched {
        fake: Fake::default(),
        controller: c.clone(),
        acting_during_act: AtomicBool::new(false),
    });
    let worker = {
        let (c, backend) = (c.clone(), backend.clone());
        let open = Action::Open { app: "test.notes".into() };
        std::thread::spawn(move || c.call("chat", open, &*backend, &|| true))
    };
    let until = Instant::now() + Duration::from_secs(3);
    while c.status().pending.is_empty() {
        assert!(Instant::now() < until, "no pending human approval");
        std::thread::sleep(Duration::from_millis(1));
    }
    assert!(!c.acting(), "the person has to move the mouse to answer");
    c.answer(&c.status().pending[0].id.clone(), true, false).unwrap();
    assert!(worker.join().unwrap().is_ok());
    assert!(backend.acting_during_act.load(Ordering::SeqCst));
    assert!(!c.acting());
}
#[test]
fn a_pause_holds_agents_but_not_the_persons_own_live_session() {
    let c = Controller::default();
    assert!(require_switched_on(&c.status()).is_err());
    c.configure(true, true);
    c.pause();
    assert!(require_status(&c.status()).is_err());
    assert!(require_switched_on(&c.status()).is_ok());
}
#[test]
fn revoked_caller_and_disabled_setting_cannot_use_an_old_approval() {
    let c = Arc::new(Controller::default());
    c.configure(true, true);
    let f = Fake::default();
    assert!(c.call("closed", observe(), &f, &|| false).is_err());
    let worker = {
        let c = c.clone();
        std::thread::spawn(move || {
            while c.status().pending.is_empty() {
                std::thread::yield_now();
            }
            c.configure(false, true);
        })
    };
    assert!(c.call("closed", observe(), &f, &|| true).is_err());
    worker.join().unwrap();
    assert_eq!(f.captures.load(Ordering::SeqCst), 0);
}
#[test]
fn strict_schema_and_protected_targets() {
    assert!(
        serde_json::from_value::<Action>(
            json!({"action":"open","app":"test.notes","command":"anything"})
        )
        .is_err()
    );
    assert!(
        Action::Open {
            app: "/tmp/app".into()
        }
        .validate()
        .is_err()
    );
    assert!(
        Action::Type {
            observation: "x".into(),
            element: "0".into(),
            text: "hello\n".into()
        }
        .validate()
        .is_err()
    );
    for app in [
        "com.apple.systempreferences",
        "com.apple.Terminal",
        "com.example.password.1Password",
        "com.example.desk",
    ] {
        assert!(native::protected_app(app));
    }
    assert!(!native::protected_app("com.apple.TextEdit"));
    for app in ["com.1password.1password", "com.bitwarden.desktop", "com.apple.Passwords", "com.apple.Passwords.MenuBarExtra", "com.apple.keychainaccess", "1Password"] {
        assert!(native::keeps_secrets(app) && native::protected_app(app), "{app}");
    }
    // The person asks about these, so they stay in the picture.
    for app in ["local.desk2", "com.apple.Terminal", "com.apple.systempreferences"] {
        assert!(!native::keeps_secrets(app), "{app}");
    }
    assert_eq!(tool_definition()["name"], "computer_control");
    // New actions validate strictly and are never reusable under app-wide grants.
    let key_ok = Action::Key {
        observation: "obs-1".into(),
        element: "0.1".into(),
        key: "ctrl+s".into(),
    };
    assert!(key_ok.validate().is_ok());
    assert!(!key_ok.reusable());
    assert!(
        Action::Key {
            observation: "obs-1".into(),
            element: "0.1".into(),
            key: "not_a_real_key_combo".into(),
        }
        .validate()
        .is_err()
    );
    assert!(
        !Action::DoubleClick {
            observation: "obs-1".into(),
            element: "0.1".into(),
        }
        .reusable()
    );
    assert!(
        !Action::RightClick {
            observation: "obs-1".into(),
            element: "0.1".into(),
        }
        .reusable()
    );
    assert!(
        !Action::Focus {
            observation: "obs-1".into(),
            element: "0.1".into(),
        }
        .reusable()
    );
}
