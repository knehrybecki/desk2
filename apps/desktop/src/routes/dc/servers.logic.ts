// @ts-nocheck -- logic ported from Serwery.dc.html (mockup runtime contract); real SSH inventory comes from props (routes/servers.tsx, serversModel.ts).
import { isBrowserPreview } from "@/lib/runtime";
import { nativePl } from "@/i18n/native";
import { dataPl } from "@/i18n/data";
import { DCLogic } from "@/dc/logic";
import {
  ALL_SERVICE_KINDS,
  ALL_TAGS,
  addHostToInventory,
  addServiceToHost,
  buildNextTouchEvent,
  filterHostsByTag,
  formatSshCommand,
  hostSubtitle,
  inferHostIcon,
  layoutTopology,
  recordHostChange,
  removeHostFromInventory,
  removeServiceFromHost,
  seedTouchFeed,
  tagCounts,
  totalServices,
  updateHostTags,
} from "../serversModel";

const ICONS = {
  mac: "M4 5h16a1 1 0 0 1 1 1v10H3V6a1 1 0 0 1 1-1ZM2 19h20",
  server: "M4 5h16a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM4 13h16a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1ZM7 8h.01M7 16h.01",
  mcp: "M12 3c4.97 0 9 1.34 9 3s-4.03 3-9 3-9-1.34-9-3 4.03-3 9-3ZM3 6v6c0 1.66 4.03 3 9 3s9-1.34 9-3V6M3 12v6c0 1.66 4.03 3 9 3s9-1.34 9-3v-6",
  spark: "M9 9h6v6H9ZM4 10h2m-2 4h2m12-4h2m-2 4h2M10 4v2m4-2v2m-4 12v2m4-2v2M7 6h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z",
  globe: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z",
  git: "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM18 9a9 9 0 0 1-9 9",
};

const AGENT_DEFS = [
  { id: "claude", name: "Claude Code" },
  { id: "codex", name: "Codex" },
  { id: "gemini", name: "Gemini" },
  { id: "grok", name: "Grok 4" },
  { id: "opencode", name: "opencode" },
  { id: "shell", name: "Shell" },
];

const AUTHOR_NAMES = {
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini",
  shell: "Shell",
  adam: "Właściciel",
};

function isCalm() {
  return typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function nowHHMM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function defaultPerms() {
  const out = {};
  AGENT_DEFS.forEach((a) => {
    out[a.id] = { ssh: isBrowserPreview() && (a.id === "claude" || a.id === "shell"), mcp: isBrowserPreview() && a.id === "claude" };
  });
  return out;
}

function blankHostForm() {
  return { alias: "", hostName: "", user: "", port: "22", identityFile: "", proxyJump: "", tags: ["dev"] };
}

function blankSvcForm() {
  return { name: "", port: "", kind: "web", deployPath: "" };
}

export class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.feedIntervalId = null;
    this.feedSeq = 1;
    this.seededForCount = -1;
    this.latestActivity = props.activity;
    const hosts = props.inventory?.hosts || [];
    this.state = {
      selected: hosts[0]?.alias || "mac",
      highlightEdge: null,
      tagFilter: "all",
      detTab: "map",
      leftTab: "feed",
      feed: isBrowserPreview() ? seedTouchFeed(hosts) : this.nativeFeed(props.activity),
      feedLive: !isBrowserPreview() || !isCalm(),
      feedTypeFilter: "all",
      feedHostFilter: "all",
      selectedFeedId: "",
      expandedDiffs: {},
      accessMap: {},
      headMenuOpen: false,
      nodeMenuOpen: false,
      forceEmpty: false,
      syncBusy: false,
      mapBusy: false,
      mapResultBusy: false,
      dlg: null,
      form: blankHostForm(),
      svcForm: blankSvcForm(),
      formError: "",
    };
    if (hosts.length > 0) this.seededForCount = hosts.length;
  }

  nativeFeed(events = []) {
    const kinds = { saved: "srv.activity.saved", removed: "srv.activity.removed",
      scanned: "srv.activity.scanned", prepared: "srv.activity.prepared", mapped: "srv.activity.mapped" };
    return events.filter(ev => kinds[ev.kind]).map(ev => ({
      id: ev.id, agent: "shell", agentName: "Desk", session: "", project: "",
      hostId: ev.host || "mac", type: ["saved", "removed", "mapped"].includes(ev.kind) ? "change" : "read",
      text: this.tr(dataPl[kinds[ev.kind]], { n: ev.count }), answer: "",
      time: new Date(ev.tsMs).toLocaleString(), pending: false, decision: "", diffLines: [], fresh: false,
    }));
  }

  componentDidMount() {
    if (!isBrowserPreview()) return;
    this.feedIntervalId = setInterval(() => {
      if (!this.state.feedLive || isCalm()) return;
      const hosts = this.props.inventory?.hosts || [];
      if (hosts.length === 0) return;
      const ev = buildNextTouchEvent(hosts, this.feedSeq++);
      if (!ev) return;
      this.setState((s) => ({ feed: [ev, ...s.feed].slice(0, 18) }));
    }, 6000);
  }

  componentDidUpdate() {
    if (!isBrowserPreview() && this.latestActivity !== this.props.activity) {
      this.latestActivity = this.props.activity;
      if (this.state.feedLive) this.setState({ feed: this.nativeFeed(this.props.activity) });
    }
    const hosts = this.props.inventory?.hosts || [];
    if (this.seededForCount <= 0 && hosts.length > 0) {
      this.seededForCount = hosts.length;
      this.setState((s) => ({
        selected: s.selected === "mac" || !hosts.some((h) => h.alias === s.selected) ? hosts[0].alias : s.selected,
        feed: isBrowserPreview() && !s.feed.length ? seedTouchFeed(hosts) : s.feed,
      }));
    } else if (this.state.selected !== "mac" && hosts.length > 0 && !hosts.some((h) => h.alias === this.state.selected)) {
      this.setState({ selected: hosts[0].alias });
    }
  }

  componentWillUnmount() {
    if (this.feedIntervalId) clearInterval(this.feedIntervalId);
  }

  pluralHosts(n) {
    if (n === 1) return this.tr("1 host");
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return this.tr("{n} hosty", { n });
    return this.tr("{n} hostów", { n });
  }

  pluralServices(n) {
    if (n === 1) return this.tr("1 usługa");
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return this.tr("{n} usługi", { n });
    return this.tr("{n} usług", { n });
  }

  pluralChanges(n) {
    if (n === 1) return this.tr("1 zmiana");
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return this.tr("{n} zmiany", { n });
    return this.tr("{n} zmian", { n });
  }

  pluralSessions(n) {
    if (n === 1) return this.tr("1 sesja");
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return this.tr("{n} sesje", { n });
    return this.tr("{n} sesji", { n });
  }

  withChange(inv, alias, text) {
    return recordHostChange(inv, alias, text, new Date().toISOString(), isBrowserPreview() ? "adam" : "owner");
  }

  copyText(text) {
    if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    this.props.toast(this.tr("Skopiowano: {text}", { text }));
  }

  async saveInventory(next, msg) {
    try {
      await this.props.actions.saveInventory(next);
      if (msg) this.props.toast(msg);
    } catch (e) {
      this.props.toast(this.tr("Błąd: {e}", { e: String(e) }));
    }
  }

  async runSync() {
    if (this.state.syncBusy) return;
    this.setState({ syncBusy: true, headMenuOpen: false });
    try {
      const res = await this.props.actions.syncSsh();
      this.setState({ syncBusy: false, forceEmpty: false });
      this.props.toast(
        this.tr("Zsynchronizowano ~/.ssh/config · +{added} nowych, {updated} zaktualizowanych", {
          added: res.added,
          updated: res.updated,
        }),
      );
    } catch (e) {
      this.setState({ syncBusy: false });
      this.props.toast(this.tr("Błąd: {e}", { e: String(e) }));
    }
  }

  async runMapWithClaude(host) {
    if (!host || this.state.mapBusy) return;
    this.setState({ mapBusy: true, headMenuOpen: false, nodeMenuOpen: false });
    try {
      await this.props.actions.mapWithClaude(host);
    } finally {
      this.setState({ mapBusy: false });
    }
  }

  async runLoadMapResult(host) {
    if (!host || this.state.mapResultBusy) return;
    this.setState({ mapResultBusy: true, headMenuOpen: false, nodeMenuOpen: false });
    try {
      const next = await this.props.actions.loadMapResult(host.alias);
      if (next) {
        await this.saveInventory(this.withChange(next, host.alias, this.tr("Wczytano wynik mapowania")));
      }
    } catch (e) {
      this.props.toast(this.tr("Błąd: {e}", { e: String(e) }));
    } finally {
      this.setState({ mapResultBusy: false });
    }
  }

  resolveFeedDecision(ev, decision) {
    if (!isBrowserPreview()) return;
    const approved = decision === "approved";
    this.setState((s) => ({
      feed: s.feed.map((x) => (x.id === ev.id ? { ...x, pending: false, decision } : x)),
    }));
    const inv = this.props.inventory || { hosts: [], knownHostsCount: 0, changes: {} };
    const text = approved ? this.tr("Zatwierdzono: {text}", { text: ev.text }) : this.tr("Odrzucono: {text}", { text: ev.text });
    void this.saveInventory(this.withChange(inv, ev.hostId, text));
    this.props.toast(
      approved
        ? this.tr("Zatwierdzono zmianę na {host}.", { host: ev.hostId })
        : this.tr("Odrzucono zmianę na {host}.", { host: ev.hostId }),
    );
  }

  renderVals() {
    const s = this.state;
    const inv = this.props.inventory || { hosts: [], knownHostsCount: 0 };
    const hosts = inv.hosts || [];
    const isEmpty = hosts.length === 0 || s.forceEmpty;
    const topo = layoutTopology(hosts);
    const counts = tagCounts(hosts);
    const filteredHosts = filterHostsByTag(hosts, s.tagFilter);

    const pendingByHost = {};
    const sessionsByHost = {};
    s.feed.forEach((ev) => {
      if (ev.pending) pendingByHost[ev.hostId] = (pendingByHost[ev.hostId] || 0) + 1;
      if (ev.session) {
        if (!sessionsByHost[ev.hostId]) sessionsByHost[ev.hostId] = new Set();
        sessionsByHost[ev.hostId].add(ev.session);
      }
    });

    const nodes = topo.nodes.map((n) => {
      const pendCount = n.mac ? 0 : pendingByHost[n.id] || 0;
      const sessCount = n.mac ? 0 : sessionsByHost[n.id] ? sessionsByHost[n.id].size : 0;
      const hasPending = pendCount > 0;
      const hasSessions = sessCount > 0;
      return {
        x: n.x,
        top: n.top,
        width: n.width,
        selected: s.selected === n.id,
        mac: n.mac,
        hasPending,
        hasSessions,
        hasBadges: hasPending || hasSessions,
        pendingText: this.pluralChanges(pendCount),
        sessionText: this.pluralSessions(sessCount),
        dot: hasPending ? "dot--amber" : isBrowserPreview() ? "dot--emerald" : "",
        icon: ICONS[n.icon] || ICONS.server,
        title: n.title,
        subtitle: n.subtitle,
        label: `${n.title} · ${n.subtitle}`,
        pick: () => this.setState({ selected: n.id, highlightEdge: null, nodeMenuOpen: false }),
      };
    });

    const links = topo.edges.map((e) => {
      const hasPend = !!pendingByHost[e.to];
      const highlighted = s.highlightEdge === e.id || s.selected === e.to;
      const edgeColor = hasPend ? "var(--amber)" : highlighted ? "var(--accent)" : isBrowserPreview() ? "var(--emerald)" : "var(--fg-subtle)";
      return {
        id: e.id,
        path: e.path,
        cls: isBrowserPreview() && e.dashed && !isCalm() ? "dn-wire edge edge-flow" : "dn-wire edge",
        color: edgeColor,
        weight: s.highlightEdge === e.id ? 3.2 : highlighted ? 2.6 : 1.9,
        opacity: highlighted ? 1 : 0.72,
        caption: `translate(${e.mx} ${e.my})`,
        left: Math.round(-e.pillW / 2),
        width: e.pillW,
        border: highlighted || hasPend ? edgeColor : "var(--hairline-strong)",
        ink: hasPend ? "var(--amber)" : "var(--fg)",
        text: e.labelText,
      };
    });

    const selectedHost = s.selected === "mac" ? null : hosts.find((h) => h.alias === s.selected) || hosts[0] || null;
    const isRemote = !!selectedHost;
    const selId = selectedHost ? selectedHost.alias : "mac";
    const sshCmd = selectedHost ? formatSshCommand(selectedHost) : "";
    const copyCmd = sshCmd ?? "";
    const hostAccess = selectedHost ? s.accessMap[selectedHost.alias] || defaultPerms() : {};
    const accessChips = [];
    if (selectedHost) {
      AGENT_DEFS.forEach((ag) => {
        const p = hostAccess[ag.id];
        if (p && (p.ssh || p.mcp)) {
          const modeTxt = p.ssh && p.mcp ? "SSH, MCP" : p.ssh ? "SSH" : "MCP";
          accessChips.push({ id: ag.id, label: `${ag.name} (${modeTxt})` });
        }
      });
    }
    if (isBrowserPreview()) accessChips.push({ id: "adam", label: this.tr("Właściciel (klucz)") });

    const selPending = selectedHost ? pendingByHost[selectedHost.alias] || 0 : 0;
    const changes = selectedHost ? (inv.changes && inv.changes[selectedHost.alias]) || [] : [];

    const det = {
      isRemote,
      noSsh: !isRemote,
      title: selectedHost ? selectedHost.alias : this.tr("Ten Mac"),
      subtitle: selectedHost ? hostSubtitle(selectedHost) : "~/.ssh/config",
      icon: selectedHost ? ICONS[inferHostIcon(selectedHost)] || ICONS.server : ICONS.mac,
      dot: selPending > 0 ? "dot--amber" : isBrowserPreview() ? "dot--emerald" : "",
      statusCls: selPending > 0 ? "badge badge--amber" : isBrowserPreview() ? "badge badge--emerald" : "badge",
      statusText: selPending > 0 ? this.pluralChanges(selPending) : isRemote ? (isBrowserPreview() ? "SSH" : this.tr(nativePl["native.configured"])) : this.tr("Lokalnie"),
      hostName: selectedHost?.hostName || "—",
      user: selectedHost?.user || "—",
      port: selectedHost ? String(selectedHost.port) : "—",
      proxyJump: selectedHost?.proxyJump || "—",
      identityFile: selectedHost?.identityFile || "",
      hasIdentity: !!selectedHost?.identityFile,
      noIdentity: !selectedHost?.identityFile,
      copyCmd,
      copyLabel: this.tr("Kopiuj {text}", { text: copyCmd || "ssh" }),
      tagChips: selectedHost
        ? ALL_TAGS.map((tg) => ({
            label: tg,
            on: selectedHost.tags.includes(tg),
            toggle: () => {
              const next = this.withChange(updateHostTags(inv, selectedHost.alias, tg), selectedHost.alias, this.tr("Zmieniono tag {tag}", { tag: tg }));
              void this.saveInventory(next);
            },
          }))
        : [],
      services: (selectedHost?.services || []).map((svc, idx) => ({
        name: svc.name,
        kindLabel: svc.kind,
        hasPort: svc.port > 0,
        portText: `:${svc.port}`,
        hasPath: !!svc.deployPath,
        deployPath: svc.deployPath || "",
        copyPath: () => {
          if (svc.deployPath) this.copyText(svc.deployPath);
        },
        removeAria: this.tr("Usuń usługę {name}", { name: svc.name }),
        remove: () => {
          if (!selectedHost) return;
          const next = this.withChange(removeServiceFromHost(inv, selectedHost.alias, idx), selectedHost.alias, this.tr("Usunięto usługę: {name}", { name: svc.name }));
          void this.saveInventory(next, this.tr("Usunięto usługę {name}.", { name: svc.name }));
        },
      })),
      serviceCountLabel: this.pluralServices(selectedHost?.services.length || 0),
      hasServices: !!selectedHost && selectedHost.services.length > 0,
      noServices: !selectedHost || selectedHost.services.length === 0,
      emptyServicesText: isRemote
        ? this.tr("Brak wykrytych usług. Zmapuj z Claude lub dodaj usługę ręcznie.")
        : this.tr("Wybierz host z mapy lub listy, aby zobaczyć jego usługi."),
      accessChips,
      hasChanges: changes.length > 0,
      noChanges: changes.length === 0,
      changes: changes.map((ch) => ({
        authorId: ch.authorId,
        authorName: !isBrowserPreview() && (ch.authorId === "owner" || ch.authorId === "adam") ? this.tr("Ty") : this.tr(AUTHOR_NAMES[ch.authorId] || ch.authorId),
        text: ch.text,
        time: ch.time,
      })),
    };

    const hostRows = filteredHosts.map((h) => ({
      alias: h.alias,
      icon: ICONS[inferHostIcon(h)] || ICONS.server,
      sub: `${h.user ? `${h.user}@` : ""}${hostSubtitle(h)}${h.proxyJump ? ` · via ${h.proxyJump}` : ""}`,
      tags: h.tags.map((tg) => ({ label: tg })),
      serviceLabel: this.pluralServices(h.services.length),
      selected: s.selected === h.alias,
      pick: () => this.setState({ selected: h.alias, highlightEdge: `e-${h.alias}`, nodeMenuOpen: false }),
    }));

    const filteredFeed = s.feed.filter((ev) => {
      if (s.feedTypeFilter !== "all" && ev.type !== s.feedTypeFilter) return false;
      if (s.feedHostFilter !== "all" && ev.hostId !== s.feedHostFilter) return false;
      return true;
    });
    const pendingTotal = s.feed.filter((ev) => ev.pending).length;

    const feedItems = filteredFeed.map((ev) => {
      const typeLabel = ev.type === "read" ? this.tr("Odczyt") : ev.type === "question" ? this.tr("Pytanie") : this.tr("Zmiana");
      const typeCls =
        ev.type === "change"
          ? ev.pending
            ? "badge badge--amber"
            : ev.decision === "rejected"
              ? "badge badge--rose"
              : "badge badge--emerald"
          : "badge";
      const statusText =
        ev.decision === "approved"
          ? this.tr("Zatwierdzono")
          : ev.decision === "rejected"
            ? this.tr("Odrzucono")
            : ev.type === "question"
              ? this.tr("Odpowiedziano z inwentarza")
              : "";
      const statusCls = ev.decision === "approved" ? "t-emerald dn-small" : ev.decision === "rejected" ? "t-rose dn-small" : "muted dn-small";
      const showDiff = !!s.expandedDiffs[ev.id];
      return {
        agent: ev.agent,
        agentName: ev.agentName,
        session: ev.session,
        project: ev.project,
        hostTitle: ev.hostId,
        typeLabel,
        typeCls,
        time: ev.time,
        text: ev.text,
        hasAnswer: !!ev.answer,
        answer: ev.answer,
        pending: ev.pending,
        notPending: !ev.pending,
        hasSession: !!ev.session,
        statusText,
        statusCls,
        active: s.selectedFeedId === ev.id,
        rowCls: ev.fresh ? "dn-ev flash" : "dn-ev",
        selectLabel: this.tr("Podświetl {host} na mapie", { host: ev.hostId }),
        showDiff,
        diffBtnLabel: showDiff ? this.tr("Ukryj diff") : this.tr("Pokaż diff"),
        diffLines: ev.diffLines || [],
        select: () => this.setState({ selected: ev.hostId, highlightEdge: `e-${ev.hostId}`, selectedFeedId: ev.id }),
        toggleDiff: () => this.setState((st) => ({ expandedDiffs: { ...st.expandedDiffs, [ev.id]: !st.expandedDiffs[ev.id] } })),
        approve: () => this.resolveFeedDecision(ev, "approved"),
        reject: () => this.resolveFeedDecision(ev, "rejected"),
        openSession: () => {
          this.props.actions.openSessionsScreen(ev.hostId);
        },
      };
    });

    const agents = AGENT_DEFS.map((ag) => {
      const perms = hostAccess[ag.id] || { ssh: false, mcp: false };
      return {
        id: ag.id,
        name: ag.name,
        rights: [
          {
            name: "SSH",
            on: !!perms.ssh,
            label: `${ag.name} SSH · ${selId}`,
            toggle: () => {
              if (!isBrowserPreview()) { this.props.toast?.(this.tr(nativePl["native.unavailable"])); return; }
              const nextVal = !perms.ssh;
              this.setState((st) => ({
                accessMap: {
                  ...st.accessMap,
                  [selId]: {
                    ...(st.accessMap[selId] || defaultPerms()),
                    [ag.id]: { ...perms, ssh: nextVal },
                  },
                },
              }));
              this.props.toast(
                this.tr("{agent}: {state} SSH na {host}.", {
                  agent: ag.name,
                  state: nextVal ? this.tr("włączono") : this.tr("wyłączono"),
                  host: selId,
                }),
              );
            },
          },
          {
            name: "MCP",
            on: !!perms.mcp,
            label: `${ag.name} MCP · ${selId}`,
            toggle: () => {
              if (!isBrowserPreview()) { this.props.toast?.(this.tr(nativePl["native.unavailable"])); return; }
              const nextVal = !perms.mcp;
              this.setState((st) => ({
                accessMap: {
                  ...st.accessMap,
                  [selId]: {
                    ...(st.accessMap[selId] || defaultPerms()),
                    [ag.id]: { ...perms, mcp: nextVal },
                  },
                },
              }));
              this.props.toast(
                this.tr("{agent}: {state} MCP na {host}.", {
                  agent: ag.name,
                  state: nextVal ? this.tr("włączono") : this.tr("wyłączono"),
                  host: selId,
                }),
              );
            },
          },
        ],
      };
    });

    const knownHostsLabel = this.tr("known_hosts: {n}", { n: inv.knownHostsCount });
    const totalSvc = totalServices(hosts);
    const mapDisabled = !isRemote || s.mapBusy;
    const mapResultDisabled = !isRemote || s.mapResultBusy;

    return {
      isEmpty,
      showWorkspace: !isEmpty,
      headDotCls: isEmpty || !isBrowserPreview() ? "dot" : "dot dot--emerald",
      headStatus: isEmpty
        ? this.tr("Brak hostów w ~/.ssh/config")
        : `${this.pluralHosts(hosts.length)}, ${this.pluralServices(totalSvc)} · ${knownHostsLabel}`,
      emptyDesc: this.tr("Zaimportuj aliasy z ~/.ssh/config lub dodaj serwer ręcznie, a potem zmapuj usługi z Claude."),
      mapDisabled,
      mapResultDisabled,
      mapLabel: s.mapBusy ? this.tr("Przygotowuję prompt…") : this.tr("Zmapuj z Claude"),
      mapResultLabel: s.mapResultBusy ? this.tr("Wczytuję…") : this.tr("Wczytaj wynik mapowania"),
      mapWithClaude: () => {
        if (selectedHost) void this.runMapWithClaude(selectedHost);
      },
      loadMapResult: () => {
        if (selectedHost) void this.runLoadMapResult(selectedHost);
      },
      mapBusy: s.mapBusy,
      mapResultBusy: s.mapResultBusy,
      /** Desk knows that a host is written down, not that it answers: outside the preview it is not green. */
      configuredDotCls: isBrowserPreview() ? "dot dot--emerald" : "dot",
      syncBusy: s.syncBusy,
      syncIconCls: s.syncBusy ? "is-loading-icon" : "",
      syncLabel: s.syncBusy ? this.tr("Skanuję ~/.ssh/config…") : this.tr("Synchronizuj ~/.ssh/config"),
      syncSsh: () => void this.runSync(),
      syncSshFromMenu: () => void this.runSync(),
      emptyToggleLabel: s.forceEmpty ? this.tr("Pokaż mapę") : this.tr("Pokaż widok początkowy"),
      toggleEmptyView: () => this.setState((st) => ({ forceEmpty: !st.forceEmpty, headMenuOpen: false })),
      headMenuOpen: s.headMenuOpen,
      nodeMenuOpen: s.nodeMenuOpen,
      toggleHeadMenu: () => this.setState((st) => ({ headMenuOpen: !st.headMenuOpen, nodeMenuOpen: false })),
      toggleNodeMenu: () => this.setState((st) => ({ nodeMenuOpen: !st.nodeMenuOpen, headMenuOpen: false })),
      closeMenus: () => {
        if (s.headMenuOpen || s.nodeMenuOpen) this.setState({ headMenuOpen: false, nodeMenuOpen: false });
      },
      stop: (e) => e.stopPropagation(),
      keys: (e) => {
        if (e.key === "Escape" && (s.dlg || s.headMenuOpen || s.nodeMenuOpen)) {
          e.stopPropagation();
          this.setState({ dlg: null, headMenuOpen: false, nodeMenuOpen: false, formError: "" });
        }
      },
      knownHostsLabel,
      viewBox: topo.viewBox,
      links,
      nodes,
      hostCount: String(filteredHosts.length),
      tagFilters: [
        { id: "all", label: `${this.tr("Wszystko")} (${counts.all})` },
        { id: "prod", label: `prod (${counts.prod})` },
        { id: "staging", label: `staging (${counts.staging})` },
        { id: "dev", label: `dev (${counts.dev})` },
      ].map((tf) => ({
        label: tf.label,
        on: s.tagFilter === tf.id,
        pick: () => this.setState({ tagFilter: tf.id }),
      })),
      hostRows,
      hasFilteredHosts: hostRows.length > 0,
      noFilteredHosts: hostRows.length === 0,
      leftTabIsFeed: s.leftTab === "feed",
      leftTabIsAccess: s.leftTab === "access",
      pickLeftFeed: () => this.setState({ leftTab: "feed" }),
      pickLeftAccess: () => this.setState({ leftTab: "access" }),
      openAccessTab: () => this.setState({ leftTab: "access" }),
      feedTotal: String(s.feed.length),
      hasPendingChanges: pendingTotal > 0,
      pendingCountLabel: this.tr("{n} do decyzji", { n: pendingTotal }),
      feedLiveNote: s.feedLive ? this.tr(isBrowserPreview() ? "Na żywo · stan lokalny" : dataPl["srv.activity.live"]) : this.tr("Wstrzymano"),
      feedLiveBtn: s.feedLive ? this.tr("Wstrzymaj") : this.tr("Wznów"),
      toggleFeedLive: () => this.setState((st) => ({ feedLive: !st.feedLive, ...(!isBrowserPreview() && !st.feedLive ? { feed: this.nativeFeed(this.props.activity) } : {}) })),
      feedTypeFilters: [
        { id: "all", label: this.tr("Wszystko") },
        { id: "read", label: this.tr("Odczyt") },
        { id: "question", label: this.tr("Pytania") },
        { id: "change", label: this.tr("Zmiany") },
      ].map((tf) => ({
        label: tf.label,
        on: s.feedTypeFilter === tf.id,
        pick: () => this.setState({ feedTypeFilter: tf.id }),
      })),
      feedHostFilter: s.feedHostFilter,
      hostFilterOptions: hosts.map((h) => ({ id: h.alias, label: h.alias })),
      onFeedHostFilter: (e) => this.setState({ feedHostFilter: e.target.value }),
      hasFeedItems: feedItems.length > 0,
      noFeedItems: feedItems.length === 0,
      feedEmptyText: this.tr(isBrowserPreview() ? "Brak zdarzeń dla wybranych filtrów." : this.props.activityError ? dataPl["srv.activity.error"] : nativePl["native.activity"]),
      nativeOnly: !isBrowserPreview(), nativeUnavailable: this.tr(nativePl["native.unavailable"]),
      feedItems,
      accessAllowed: isRemote,
      accessDenied: !isRemote,
      accessHost: selectedHost ? `${selectedHost.alias} · ${hostSubtitle(selectedHost)}` : "",
      agents,
      detTabIsMap: s.detTab === "map",
      detTabIsSsh: s.detTab === "ssh",
      pickDetMap: () => this.setState({ detTab: "map" }),
      pickDetSsh: () => this.setState({ detTab: "ssh" }),
      det,
      openTerminal: () => {
        if (selectedHost) void this.props.actions.openSshTerminal(selectedHost);
      },
      copyCmd: () => {
        if (selectedHost && sshCmd === null) this.props.toast(this.tr("Niebezpieczna nazwa hosta w ~/.ssh/config"));
        else if (copyCmd) this.copyText(copyCmd);
      },
      copyCmdFromMenu: () => {
        this.setState({ nodeMenuOpen: false });
        if (selectedHost && sshCmd === null) this.props.toast(this.tr("Niebezpieczna nazwa hosta w ~/.ssh/config"));
        else if (copyCmd) this.copyText(copyCmd);
      },
      copyIdentity: () => {
        if (selectedHost?.identityFile) this.copyText(selectedHost.identityFile);
      },
      dlg: { isAdd: s.dlg === "add", isService: s.dlg === "service", isRemove: s.dlg === "remove" },
      openAdd: () => this.setState({ dlg: "add", form: blankHostForm(), formError: "", headMenuOpen: false, nodeMenuOpen: false }),
      openAddService: () => this.setState({ dlg: "service", svcForm: blankSvcForm(), formError: "", nodeMenuOpen: false }),
      openRemove: () => this.setState({ dlg: "remove", formError: "", nodeMenuOpen: false }),
      closeAll: () => this.setState({ dlg: null, formError: "" }),
      form: s.form,
      svcForm: s.svcForm,
      formError: s.formError,
      hasFormError: !!s.formError,
      onFormAlias: (e) => this.setState((st) => ({ form: { ...st.form, alias: e.target.value }, formError: "" })),
      onFormPort: (e) => this.setState((st) => ({ form: { ...st.form, port: e.target.value }, formError: "" })),
      onFormHostName: (e) => this.setState((st) => ({ form: { ...st.form, hostName: e.target.value }, formError: "" })),
      onFormUser: (e) => this.setState((st) => ({ form: { ...st.form, user: e.target.value }, formError: "" })),
      onFormIdentity: (e) => this.setState((st) => ({ form: { ...st.form, identityFile: e.target.value }, formError: "" })),
      onFormProxyJump: (e) => this.setState((st) => ({ form: { ...st.form, proxyJump: e.target.value }, formError: "" })),
      formTags: ALL_TAGS.map((tg) => ({
        label: tg,
        on: s.form.tags.includes(tg),
        toggle: () =>
          this.setState((st) => ({
            form: {
              ...st.form,
              tags: st.form.tags.includes(tg) ? st.form.tags.filter((x) => x !== tg) : [...st.form.tags, tg],
            },
          })),
      })),
      submitAdd: () => {
        const alias = s.form.alias.trim();
        if (!alias) {
          this.setState({ formError: this.tr("Podaj alias hosta.") });
          return;
        }
        if (hosts.some((h) => h.alias === alias)) {
          this.setState({ formError: this.tr("Host o takim aliasie już istnieje.") });
          return;
        }
        const parsedPort = parseInt(s.form.port, 10);
        const port = Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 22;
        const newHost = {
          alias,
          hostName: s.form.hostName.trim() || null,
          user: s.form.user.trim() || null,
          port,
          identityFile: s.form.identityFile.trim() || null,
          proxyJump: s.form.proxyJump.trim() || null,
          tags: s.form.tags,
          services: [],
        };
        const next = this.withChange(addHostToInventory(inv, newHost), alias, this.tr("Dodano serwer z poziomu Desk"));
        this.setState({ dlg: null, selected: alias, forceEmpty: false, formError: "" });
        void this.saveInventory(next, this.tr("Dodano serwer {alias}.", { alias }));
      },
      onSvcName: (e) => this.setState((st) => ({ svcForm: { ...st.svcForm, name: e.target.value }, formError: "" })),
      onSvcPort: (e) => this.setState((st) => ({ svcForm: { ...st.svcForm, port: e.target.value }, formError: "" })),
      onSvcDeployPath: (e) => this.setState((st) => ({ svcForm: { ...st.svcForm, deployPath: e.target.value }, formError: "" })),
      svcKinds: ALL_SERVICE_KINDS.map((k) => ({
        label: k,
        on: s.svcForm.kind === k,
        pick: () => this.setState((st) => ({ svcForm: { ...st.svcForm, kind: k } })),
      })),
      submitService: () => {
        if (!selectedHost) return;
        const name = s.svcForm.name.trim();
        if (!name) {
          this.setState({ formError: this.tr("Podaj nazwę usługi.") });
          return;
        }
        const parsedPort = parseInt(s.svcForm.port, 10);
        const port = Number.isFinite(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 0;
        const next = this.withChange(
          addServiceToHost(inv, selectedHost.alias, {
            name,
            port,
            kind: s.svcForm.kind,
            deployPath: s.svcForm.deployPath.trim() || null,
          }),
          selectedHost.alias,
          this.tr("Dodano usługę: {name}", { name }),
        );
        this.setState({ dlg: null, formError: "" });
        void this.saveInventory(next, this.tr("Dodano usługę {name}.", { name }));
      },
      confirmRemove: () => {
        if (!selectedHost) return;
        const alias = selectedHost.alias;
        const next = removeHostFromInventory(inv, alias);
        this.setState({ dlg: null, selected: next.hosts[0]?.alias || "mac" });
        void this.saveInventory(next, this.tr("Usunięto serwer {alias} z inwentarza.", { alias }));
      },
    };
  }
}
