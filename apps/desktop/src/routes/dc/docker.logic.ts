// @ts-nocheck -- logic ported from Docker.dc.html (mockup runtime contract); data and actions come from props (routes/docker.tsx, dockerModel.ts).
import { DCLogic } from "@/dc/logic";
import {
  deriveNetworks,
  dockerAddressProblem,
  formatBytes,
  formatCpu,
  isRunningState,
  isSafeContainerRef,
  isStoppedState,
  isTroubleContainer,
  parseDockerError,
  parseLogLine,
  resourceColor,
  splitDockerUrl,
  summarizeResources,
} from "../dockerModel";

const ACCESS_LEVELS = ["none", "readLogs", "control"];
const MAX_LOGS = 400;

function formatActiveCount(tr, n) {
  if (n === 1) return tr("1 aktywny kontener");
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return tr("{n} aktywne kontenery", { n });
  }
  return tr("{n} aktywnych kontenerów", { n });
}

function formatUsedCount(tr, n) {
  if (n === 1) return tr("1 kontener");
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return tr("{n} kontenery", { n });
  }
  return tr("{n} kontenerów", { n });
}

function formatGitState(tr, info) {
  if (!info || !info.branch) return "";
  const branch = info.branch;
  const n = info.dirtyCount || 0;
  if (n === 0) return tr("Gałąź {branch}, bez niezacommitowanych zmian", { branch });
  if (n === 1) return tr("Gałąź {branch}, 1 niezacommitowana zmiana", { branch });
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return tr("Gałąź {branch}, {n} niezacommitowane zmiany", { branch, n });
  }
  return tr("Gałąź {branch}, {n} niezacommitowanych zmian", { branch, n });
}

export class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.logStreamId = null;
    this.logReqSeq = 0;
    this.checkSeq = 0;
    this.testSeq = 0;
    this.state = {
      hostMenuOpen: false,
      hostChecks: {},
      retrying: false,
      tab: "containers",
      imgFilter: "all",
      headerMenuOpen: false,
      openMenuId: null,
      busyIds: {},
      busyGroups: {},
      busyAccess: {},
      dlg: null,
      logsTarget: null,
      logsRaw: [],
      logsLoading: false,
      logFilter: "",
      logFollow: true,
      pausedLogs: [],
    };
  }

  componentWillUnmount() {
    this.stopStream();
  }

  stopStream() {
    this.logReqSeq += 1;
    const id = this.logStreamId;
    this.logStreamId = null;
    if (id !== null && this.props.actions && this.props.actions.stopLogStream) {
      this.props.actions.stopLogStream(id);
    }
  }

  setOverlayPreview(open) {
    if (this.props.actions && this.props.actions.setPreviewVisible) {
      this.props.actions.setPreviewVisible(!open);
    }
  }

  async startStream(containerId) {
    this.stopStream();
    const seq = this.logReqSeq;
    const actions = this.props.actions;
    this.setState({ logsLoading: true, logsRaw: [], pausedLogs: [] });
    try {
      const streamId = await actions.followLogs(containerId, 200, (line) => {
        if (seq !== this.logReqSeq) return;
        const parsed = parseLogLine(line);
        this.setState((s) => {
          if (!s.logsTarget || s.logsTarget.id !== containerId) return null;
          if (!s.logFollow) {
            return { logsLoading: false, pausedLogs: [...s.pausedLogs, parsed].slice(-200) };
          }
          return { logsLoading: false, logsRaw: [...s.logsRaw, parsed].slice(-MAX_LOGS) };
        });
      });
      if (seq !== this.logReqSeq) {
        actions.stopLogStream(streamId);
        return;
      }
      this.logStreamId = streamId;
      this.setState({ logsLoading: false });
    } catch (e) {
      if (seq !== this.logReqSeq) return;
      try {
        const lines = await actions.fetchLogs(containerId, 200);
        if (seq !== this.logReqSeq) return;
        this.setState({ logsLoading: false, logsRaw: lines.map(parseLogLine) });
      } catch (fallbackErr) {
        if (seq !== this.logReqSeq) return;
        this.setState({ logsLoading: false });
        const toast = this.props.toast || (() => {});
        toast(this.tr("Błąd: {e}", { e: this.errorText(fallbackErr || e) }));
      }
    }
  }

  openLogsDrawer(container) {
    this.setState({
      openMenuId: null,
      headerMenuOpen: false,
      logsTarget: container,
      logFilter: "",
      logFollow: true,
      pausedLogs: [],
    });
    this.setOverlayPreview(true);
    void this.startStream(container.id);
  }

  closeLogsDrawer() {
    this.stopStream();
    const hadDlg = !!this.state.dlg;
    this.setState({ logsTarget: null, logsRaw: [], logsLoading: false, pausedLogs: [] });
    if (!hadDlg) this.setOverlayPreview(false);
  }

  closeDialog() {
    this.testSeq += 1;
    const hadLogs = !!this.state.logsTarget;
    this.setState({ dlg: null });
    if (!hadLogs) this.setOverlayPreview(false);
  }

  copyText(text, message) {
    if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    const toast = this.props.toast || (() => {});
    toast(message);
  }

  errorText(e) {
    const err = parseDockerError(e);
    if (err.kind === "noAnswer") return this.tr("serwer nie odpowiada");
    if (err.kind === "notInstalled") return this.tr("Brak Docker CLI");
    if (err.kind === "daemonDown") return this.tr("Silnik zatrzymany");
    return e instanceof Error ? e.message : err.message;
  }

  /** Asks the servers other than the shown one how they are, only when their list opens. */
  checkHosts() {
    const seq = ++this.checkSeq;
    const shown = this.props.host ? this.props.host.id : null;
    const all = [{ id: null, url: null }, ...(this.props.hosts || [])].filter((h) => h.id !== shown);
    this.setState({ hostChecks: {} });
    for (const h of all) {
      const done = (check) => {
        if (seq === this.checkSeq) this.setState((s) => ({ hostChecks: { ...s.hostChecks, [h.id || "local"]: check } }));
      };
      this.props.actions.checkHost(h.url).then((r) => done({ ok: true, containers: r.containers }), () => done({ ok: false }));
    }
  }

  openDialog(dlg) {
    this.testSeq += 1;
    this.setState({ headerMenuOpen: false, hostMenuOpen: false, openMenuId: null, dlg });
    this.setOverlayPreview(true);
  }

  openHostForm(host) {
    const { link, address } = splitDockerUrl(host ? host.url : "");
    this.openDialog({ type: "host-form", id: host ? host.id : null, name: host ? host.name : "", link, address, tried: false, saving: false, test: null, error: "" });
  }

  /** Changes the open form; the result of an earlier test no longer applies. */
  editForm(patch) {
    this.testSeq += 1;
    this.setState((s) => (s.dlg && s.dlg.type === "host-form" ? { dlg: { ...s.dlg, test: null, error: "", ...patch } } : null));
  }

  async testHost() {
    const f = this.state.dlg;
    if (!f || f.type !== "host-form" || f.test === "wait") return;
    if (dockerAddressProblem(f.link, f.address)) {
      this.editForm({ tried: true });
      return;
    }
    this.editForm({ test: "wait" });
    const seq = this.testSeq;
    const done = (test) => {
      if (seq === this.testSeq) this.setState((s) => (s.dlg ? { dlg: { ...s.dlg, test } } : null));
    };
    try {
      done({ ok: true, ...(await this.props.actions.checkHost(`${f.link}://${f.address}`)) });
    } catch (e) {
      done({ ok: false, noAnswer: parseDockerError(e).kind === "noAnswer", message: this.errorText(e) });
    }
  }

  async saveHost() {
    const f = this.state.dlg;
    if (!f || f.type !== "host-form" || f.saving) return;
    if (!f.name.trim() || dockerAddressProblem(f.link, f.address)) {
      this.editForm({ tried: true });
      return;
    }
    this.editForm({ saving: true });
    try {
      await this.props.actions.saveHost(f.id, f.name.trim(), `${f.link}://${f.address}`);
      this.closeDialog();
    } catch (e) {
      this.editForm({ saving: false, error: this.errorText(e) });
    }
  }

  runAction(act, id, name) {
    const { actions, toast = () => {} } = this.props;
    if (act === "stop") {
      return this.runContainerAction(id, () => actions.stopContainer(id), this.tr("Zatrzymano kontener {name}.", { name }));
    }
    toast(this.tr("Restartuję kontener {name}…", { name }));
    return this.runContainerAction(id, () => actions.restartContainer(id), this.tr("Zrestartowano kontener {name}.", { name }));
  }

  /** On a server a container is stopped or restarted only after a question that names the server. */
  askAction(act, id, name) {
    if (this.props.host) this.openDialog({ type: "confirm", act, id, name });
    else void this.runAction(act, id, name);
  }

  /** Asks before a deploy, with the folder and the state of its code. A deploy that has its terminal open is only shown. */
  askDeploy(name, path) {
    const { actions, host } = this.props;
    return this.runGroupAction(name, async () => {
      if (await actions.showDeploy(name)) {
        this.props.toast(this.tr("Terminal poprzedniego wdrożenia jest jeszcze otwarty. Zamknij go, żeby wdrożyć ponownie."));
        return;
      }
      const git = await actions.deployInfo(path).catch(() => null);
      const now = this.props;
      if (!now.host || now.host.id !== host.id || now.deployPaths[name] !== path) return;
      this.openDialog({ type: "confirm", act: "deploy", name, path, git, hostId: host.id });
    });
  }

  async runContainerAction(id, fn, doneMsg) {
    const toast = this.props.toast || (() => {});
    this.setState((s) => ({ busyIds: { ...s.busyIds, [id]: true } }));
    try {
      await fn();
      if (doneMsg) toast(doneMsg);
    } catch (e) {
      toast(this.tr("Błąd: {e}", { e: this.errorText(e) }));
    } finally {
      this.setState((s) => {
        const next = { ...s.busyIds };
        delete next[id];
        return { busyIds: next };
      });
    }
  }

  async runGroupAction(name, fn, doneMsg) {
    const toast = this.props.toast || (() => {});
    this.setState((s) => ({ busyGroups: { ...s.busyGroups, [name]: true } }));
    try {
      await fn();
      if (doneMsg) toast(doneMsg);
    } catch (e) {
      toast(this.tr("Błąd: {e}", { e: this.errorText(e) }));
    } finally {
      this.setState((s) => {
        const next = { ...s.busyGroups };
        delete next[name];
        return { busyGroups: next };
      });
    }
  }

  renderVals() {
    const tr = (text, vars) => this.tr(text, vars);
    const toast = this.props.toast || (() => {});
    const go = this.props.go || (() => {});
    const actions = this.props.actions;
    const s = this.state;

    const isLoading = !!this.props.isLoading;
    const dockerError = this.props.dockerError || null;
    const snapshot = this.props.snapshot || { groups: [], images: [], volumes: [] };
    const hosts = this.props.hosts || [];
    const host = this.props.host || null;
    const deployPaths = this.props.deployPaths || {};
    const engineOn = !isLoading && !dockerError;
    const engineOff = !isLoading && !!dockerError;

    const previewUrl = this.props.previewUrl || "";
    const previewOpen = !!previewUrl;

    const engineChipCls = engineOn
      ? "dkr-engine-chip"
      : isLoading
        ? "dkr-engine-chip is-warn"
        : "dkr-engine-chip is-off";
    const engineDotCls = engineOn
      ? "dkr-dot--emerald"
      : isLoading
        ? "dkr-dot--amber"
        : dockerError && dockerError.kind === "notInstalled"
          ? "dkr-dot--rose"
          : "dkr-dot--subtle";
    const engineChipText = engineOn
      ? tr("Silnik działa")
      : isLoading
        ? host
          ? tr("Łączę…")
          : tr("Wczytuję stan Dockera…")
        : dockerError && dockerError.kind === "notInstalled"
          ? tr("Brak Docker CLI")
          : dockerError && dockerError.kind === "daemonDown"
            ? tr("Silnik zatrzymany")
            : dockerError && dockerError.kind === "noAnswer"
              ? tr("Nie odpowiada")
              : host
                ? tr("Brak połączenia")
                : tr("Błąd Docker");

    const engineOffTitle =
      dockerError && dockerError.kind === "notInstalled"
        ? tr("Docker CLI nie jest zainstalowany")
        : dockerError && dockerError.kind === "daemonDown"
          ? tr("Docker nie działa na tym komputerze")
          : host
            ? dockerError && dockerError.kind === "noAnswer"
              ? tr("Serwer „{name}” nie odpowiada", { name: host.name })
              : tr("Nie udało się połączyć z serwerem „{name}”", { name: host.name })
            : tr("Nie udało się połączyć z Dockerem");
    const engineOffDesc =
      dockerError && dockerError.kind === "notInstalled"
        ? tr("Zainstaluj Docker lub OrbStack i kliknij Odśwież stan.")
        : dockerError && dockerError.kind === "daemonDown"
          ? tr("Uruchom demona Docker (np. OrbStack lub Docker Desktop), aby zarządzać kontenerami, obrazami i wolumenami.")
          : dockerError && dockerError.kind === "noAnswer"
            ? tr("Desk czekał 10 sekund na {url}. Sprawdź, czy serwer działa i czy masz połączenie z jego siecią.", { url: host ? host.url : "" })
            : dockerError && dockerError.message
              ? dockerError.message
              : "";

    const rawRes = summarizeResources(snapshot);
    const totalContainers = snapshot.groups.reduce((acc, g) => acc + g.containers.length, 0);
    const nets = deriveNetworks(snapshot);
    const unusedImages = snapshot.images.filter((im) => im.usedBy.length === 0);

    const res = {
      cpuText: `${rawRes.totalCpu.toFixed(1).replace(".", ",")}%`,
      cpuW: `${Math.max(0, Math.min(100, rawRes.totalCpu)).toFixed(1)}%`,
      cpuColor: resourceColor(rawRes.totalCpu),
      cpuSub: formatActiveCount(tr, rawRes.runningCount),
      ramText: rawRes.memLimitBytes
        ? `${formatBytes(rawRes.memUsedBytes)} / ${formatBytes(rawRes.memLimitBytes)}`
        : formatBytes(rawRes.memUsedBytes),
      ramW: rawRes.ramPercent !== null ? `${rawRes.ramPercent}%` : "0%",
      ramColor: rawRes.ramPercent !== null ? resourceColor(rawRes.ramPercent) : "var(--fg-muted)",
      ramSub:
        rawRes.ramPercent !== null
          ? tr("{pct}% limitu pamięci", { pct: rawRes.ramPercent })
          : tr("suma uruchomionych kontenerów"),
      diskText: formatBytes(rawRes.diskUsedBytes),
      diskW: rawRes.diskUsedBytes > 0 ? "100%" : "0%",
      diskColor: "var(--fg-muted)",
      diskSub:
        rawRes.volumesBytes !== null
          ? tr("obrazy {img} · wolumeny {vol}", {
              img: formatBytes(rawRes.imagesBytes),
              vol: formatBytes(rawRes.volumesBytes),
            })
          : tr("obrazy {img} · brak danych o rozmiarze wolumenów", {
              img: formatBytes(rawRes.imagesBytes),
            }),
    };

    const tabs = [
      { id: "containers", label: tr("Kontenery"), count: String(totalContainers) },
      { id: "images", label: tr("Obrazy"), count: String(snapshot.images.length) },
      { id: "volumes", label: tr("Wolumeny"), count: String(snapshot.volumes.length) },
      { id: "networks", label: tr("Sieci"), count: String(nets.length) },
    ].map((t) => ({
      label: t.label,
      count: t.count,
      on: s.tab === t.id,
      pick: () => this.setState({ tab: t.id, openMenuId: null, headerMenuOpen: false }),
    }));

    const levelLabel = (lvl) =>
      lvl === "control"
        ? tr("Pełny")
        : lvl === "readLogs"
          ? tr("Logi")
          : tr("Brak");

    const groups = snapshot.groups.map((g) => {
      const displayName = g.isCompose ? g.name : tr("Standalone");
      const runningInGroup = g.containers.filter((c) => isRunningState(c.state)).length;
      const hasTrouble = g.containers.some(isTroubleContainer);
      const hasStarting = g.containers.some((c) => c.health === "starting" || c.state.toLowerCase() === "restarting");
      const countCls = hasTrouble
        ? "dkr-pill--rose"
        : hasStarting
          ? "dkr-pill--amber"
          : g.containers.length > 0 && runningInGroup === g.containers.length
            ? "dkr-pill--emerald"
            : "dkr-pill--subtle";

      const containers = g.containers.map((c) => {
        const running = isRunningState(c.state);
        const stopped = isStoppedState(c.state);
        const paused = c.state.toLowerCase() === "paused";
        const restarting = c.state.toLowerCase() === "restarting";
        const trouble = isTroubleContainer(c);
        const busy = !!s.busyIds[c.id];
        const safeRef = isSafeContainerRef(c.id);

        const dotCls = trouble
          ? "dkr-dot--rose"
          : busy || restarting || c.health === "starting" || paused
            ? "dkr-dot--amber"
            : running
              ? "dkr-dot--emerald"
              : "dkr-dot--subtle";

        const healthText = busy
          ? tr("uruchamia")
          : trouble
            ? tr("niezdrowy")
            : restarting
              ? tr("restartuje")
              : c.health === "starting"
                ? tr("uruchamia")
                : paused
                  ? tr("wstrzymany")
                  : c.health === "healthy"
                    ? tr("zdrowy")
                    : running
                      ? tr("działa")
                      : tr("zatrzymany");

        const healthCls = trouble
          ? "dkr-pill--rose"
          : busy || restarting || c.health === "starting" || paused
            ? "dkr-pill--amber"
            : running
              ? "dkr-pill--emerald"
              : "dkr-pill--subtle";

        const ports = c.ports.map((p) => ({
          label: p.label,
          clickable: !!p.previewUrl,
          static: !p.previewUrl,
          title: p.previewUrl ? tr("Otwórz podgląd {url}", { url: p.previewUrl }) : p.label,
          open: () => {
            if (!p.previewUrl) return;
            void actions.openPreview(p.previewUrl).catch((e) => toast(tr("Błąd: {e}", { e: String(e) })));
          },
        }));

        const memDisplay = running
          ? c.memUsedBytes !== null
            ? formatBytes(c.memUsedBytes)
            : c.memUsage || "—"
          : "—";

        return {
          name: c.service || c.name,
          titleAttr: `${c.name} · ID ${c.id}`,
          image: c.image,
          dotCls,
          ports,
          noPorts: ports.length === 0,
          cpuText: running ? `${formatCpu(c.cpuPercent)} CPU` : "—",
          memText: memDisplay,
          healthText,
          healthCls,
          uptimeText: c.status || c.state,
          isOn: running,
          cannotRemove: !stopped,
          isBusy: busy,
          noTerm: !running || !safeRef,
          toggleLabel: running ? tr("Zatrzymaj {name}", { name: c.name }) : tr("Uruchom {name}", { name: c.name }),
          toggleTitle: running ? tr("Zatrzymaj kontener") : tr("Uruchom kontener"),
          toggle: () => {
            if (running) {
              this.askAction("stop", c.id, c.name);
            } else {
              void this.runContainerAction(
                c.id,
                () => actions.startContainer(c.id),
                tr("Uruchomiono kontener {name}.", { name: c.name }),
              );
            }
          },
          restartAria: tr("Restartuj kontener {name}", { name: c.name }),
          restart: () => this.askAction("restart", c.id, c.name),
          openLogs: () => this.openLogsDrawer(c),
          openTerm: () => {
            if (!running || !safeRef) return;
            toast(tr("Otwieram sh w kontenerze {name}", { name: c.name }));
            void actions.openTerminal(c.id).catch((e) => toast(tr("Błąd: {e}", { e: String(e) })));
          },
          menuOpen: s.openMenuId === c.id,
          moreAria: tr("Więcej akcji dla kontenera {name}", { name: c.name }),
          toggleMenu: () =>
            this.setState((st) => ({ openMenuId: st.openMenuId === c.id ? null : c.id, headerMenuOpen: false, hostMenuOpen: false })),
          copyId: () => {
            this.setState({ openMenuId: null });
            this.copyText(c.id, tr("Skopiowano ID kontenera {name} ({id}).", { name: c.name, id: c.id.slice(0, 12) }));
          },
          copyImg: () => {
            this.setState({ openMenuId: null });
            this.copyText(c.image, tr("Skopiowano obraz {image}.", { image: c.image }));
          },
          removeTitle: stopped ? tr("Usuń kontener") : tr("Najpierw zatrzymaj kontener"),
          askRemove: () => {
            if (!stopped) return;
            this.setState({
              openMenuId: null,
              dlg: {
                type: "remove-container",
                id: c.id,
                name: c.name,
                running: !stopped,
              },
            });
            this.setOverlayPreview(true);
          },
          showTrouble: trouble,
          askClaude: () => {
            toast(tr("Przejdź do Rozmowy i wklej ostatnie logi kontenera {name}.", { name: c.name }));
            go("rozmowa");
          },
        };
      });

      const groupBusy = !!s.busyGroups[g.name];
      return {
        displayName,
        ariaLabel: tr("Projekt compose {name}", { name: displayName }),
        metaText: !g.isCompose
          ? tr("Kontenery uruchomione poza docker compose")
          : g.projectDir
            ? tr("docker compose · {path}", { path: g.projectDir })
            : tr("docker compose"),
        countText: tr("{running} z {total} działa", { running: runningInGroup, total: g.containers.length }),
        countCls,
        canCompose: !host && g.isCompose && !!g.projectDir,
        canDeploy: !!host && !!deployPaths[g.name],
        deployTitle: tr("Wdróż z {path}", { path: deployPaths[g.name] || "" }),
        deploy: () => void this.askDeploy(g.name, deployPaths[g.name]),
        busy: groupBusy,
        startAll: () => {
          if (!g.projectDir) {
            toast(tr("Brak katalogu projektu compose."));
            return;
          }
          void this.runGroupAction(
            g.name,
            () => actions.composeUp(g.projectDir),
            tr("Uruchomiono projekt {name}.", { name: g.name }),
          );
        },
        stopAll: () => {
          if (!g.projectDir) {
            toast(tr("Brak katalogu projektu compose."));
            return;
          }
          void this.runGroupAction(
            g.name,
            () => actions.composeDown(g.projectDir),
            tr("Zatrzymano projekt {name}.", { name: g.name }),
          );
        },
        hasContainers: containers.length > 0,
        isEmpty: containers.length === 0,
        containers,
      };
    });

    const accessProjects = snapshot.groups.map((g) => {
      const displayName = g.isCompose ? g.name : tr("Standalone");
      const pillCls =
        g.agentAccess === "control"
          ? "dkr-pill--amber"
          : g.agentAccess === "readLogs"
            ? "dkr-pill--emerald"
            : "dkr-pill--subtle";
      const busy = !!s.busyAccess[g.name];
      return {
        displayName,
        levelLabel: levelLabel(g.agentAccess),
        pillCls,
        busy,
        ariaLabel: tr("Poziom dostępu agentów dla projektu {name}", { name: displayName }),
        levels: ACCESS_LEVELS.map((lvl) => ({
          label: levelLabel(lvl),
          on: g.agentAccess === lvl,
          pick: async () => {
            if (g.agentAccess === lvl || busy) return;
            this.setState((st) => ({ busyAccess: { ...st.busyAccess, [g.name]: true } }));
            try {
              await actions.setAgentAccess(g.name, lvl);
              toast(tr("Dostęp agentów dla {name}: {level}.", { name: displayName, level: levelLabel(lvl) }));
            } catch (e) {
              toast(tr("Błąd: {e}", { e: String(e) }));
            } finally {
              this.setState((st) => {
                const next = { ...st.busyAccess };
                delete next[g.name];
                return { busyAccess: next };
              });
            }
          },
        })),
      };
    });

    const filteredImages = s.imgFilter === "unused" ? unusedImages : snapshot.images;
    const images = filteredImages.map((im) => {
      const cnt = im.usedBy.length;
      const inUse = cnt > 0;
      return {
        repo: im.repository,
        tag: im.tag,
        sizeText: im.sizeBytes !== null ? formatBytes(im.sizeBytes) : im.size || "—",
        created: im.createdSince || im.createdAt || "—",
        useText: inUse ? formatUsedCount(tr, cnt) : tr("nieużywany"),
        useCls: inUse ? "dkr-pill--emerald" : "dkr-pill--subtle",
      };
    });

    const volumes = snapshot.volumes.map((v) => {
      const inUse = v.usedBy.length > 0;
      return {
        name: v.name,
        sizeText: v.size || "—",
        unused: !inUse,
        usedByChips: v.usedBy,
        mount: v.mountpoint || "—",
      };
    });

    const networks = nets.map((net) => ({
      name: net.name,
      project: net.project || "—",
      empty: net.containers.length === 0,
      containers: net.containers.map((c) => ({
        name: c.service || c.name,
        ariaLabel: tr("Pokaż logi kontenera {name}", { name: c.name }),
        dotCls: isTroubleContainer(c)
          ? "dkr-dot--rose"
          : isRunningState(c.state)
            ? "dkr-dot--emerald"
            : "dkr-dot--subtle",
        open: () => {
          this.setState({ tab: "containers" });
          this.openLogsDrawer(c);
        },
      })),
    }));

    const logTarget = s.logsTarget;
    const q = s.logFilter.trim().toLowerCase();
    const matchedLogs = q
      ? s.logsRaw.filter((ln) => ln.raw.toLowerCase().includes(q))
      : s.logsRaw;
    const orderedLogs = s.logFollow ? [...matchedLogs].reverse() : matchedLogs;
    const logInfo = logTarget
      ? {
          title: tr("Logi · {name}", { name: logTarget.name }),
          sub: `${logTarget.image} · ID ${logTarget.id}`,
          dotCls: isTroubleContainer(logTarget)
            ? "dkr-dot--rose"
            : isRunningState(logTarget.state)
              ? "dkr-dot--emerald"
              : "dkr-dot--subtle",
          isTrouble: isTroubleContainer(logTarget),
        }
      : { title: "", sub: "", dotCls: "dkr-dot--subtle", isTrouble: false };

    const logEmptyText = s.logsLoading
      ? tr("Ładuję logi…")
      : q && matchedLogs.length === 0
        ? tr("Brak linii pasujących do filtra.")
        : s.logsRaw.length === 0
          ? tr("Wyczyszczono bufor logów.")
          : tr("Brak linii logów.");

    const dlgState = s.dlg;
    const isRemoveContainer = !!(dlgState && dlgState.type === "remove-container");
    const dlg = {
      isRemoveContainer,
      isConfirm: !!(dlgState && dlgState.type === "confirm" && host),
      isRemoveHost: !!(dlgState && dlgState.type === "remove-host" && host),
      isHostForm: !!(dlgState && dlgState.type === "host-form"),
      isStop: !!(dlgState && dlgState.act === "stop"),
      isRestart: !!(dlgState && dlgState.act === "restart"),
      isDeploy: !!(dlgState && dlgState.act === "deploy"),
      path: (dlgState && dlgState.path) || "",
      gitText: formatGitState(tr, dlgState && dlgState.git),
      askTitle: !dlgState || dlgState.type !== "confirm"
        ? ""
        : dlgState.act === "stop"
          ? tr("Zatrzymać {name}?", { name: dlgState.name })
          : dlgState.act === "deploy"
            ? tr("Wdrożyć {name}?", { name: dlgState.name })
            : tr("Zrestartować {name}?", { name: dlgState.name }),
      hostTitle: host ? tr("Usunąć „{name}” z listy?", { name: host.name }) : "",
      title: isRemoveContainer ? tr("Usunąć kontener {name}?", { name: dlgState.name }) : "",
      body:
        dlgState && dlgState.running
          ? tr("Kontener jest uruchomiony — najpierw go zatrzymaj.")
          : tr("Kontener zostanie usunięty z listy. Powiązane wolumeny pozostaną nietknięte."),
      blocked: !!(dlgState && dlgState.running),
    };

    const f = dlg.isHostForm ? dlgState : { name: "", link: "ssh", address: "", test: null, error: "" };
    const problem = f.tried ? dockerAddressProblem(f.link, f.address) : null;
    const form = {
      title: f.id ? tr("Edytuj serwer") : tr("Dodaj serwer Dockera"),
      saveLabel: f.id ? tr("Zapisz") : tr("Dodaj serwer"),
      name: f.name,
      address: f.address,
      isSsh: f.link === "ssh",
      isTcp: f.link === "tcp",
      prefix: `${f.link}://`,
      placeholder: f.link === "ssh" ? tr("użytkownik@serwer") : tr("serwer:2375"),
      nameBad: !!f.tried && !f.name.trim(),
      addressBad: !!problem,
      addressError:
        problem === "empty"
          ? tr("Wpisz adres serwera.")
          : problem === "port"
            ? tr("Podaj port od 1 do 65535, np. 192.0.2.20:2375.")
            : tr("Sam adres serwera, bez ścieżki, hasła i spacji."),
      saving: !!f.saving,
      testing: f.test === "wait",
      testOk: !!(f.test && f.test.ok),
      testBad: !!(f.test && f.test !== "wait" && !f.test.ok),
      testText: !f.test || f.test === "wait"
        ? ""
        : f.test.ok
          ? tr("Połączono. Docker {version}, {containers}.", { version: f.test.version, containers: formatUsedCount(tr, f.test.containers) })
          : f.test.noAnswer
            ? tr("Serwer nie odpowiada po 10 sekundach. Możesz go dodać mimo to.")
            : f.test.message,
      hasError: !!f.error,
      error: f.error,
      onName: (e) => this.editForm({ name: e.target.value }),
      // A pasted full address also sets the way of connecting.
      onAddress: (e) => this.editForm(splitDockerUrl(e.target.value, f.link)),
      pickSsh: () => this.editForm({ link: "ssh", tried: false }),
      pickTcp: () => this.editForm({ link: "tcp", tried: false }),
      test: () => void this.testHost(),
      save: () => void this.saveHost(),
    };

    const hostRows = [null, ...hosts].map((h) => {
      const on = (h ? h.id : null) === (host ? host.id : null);
      const check = on
        ? isLoading ? null : { ok: engineOn, containers: totalContainers }
        : s.hostChecks[h ? h.id : "local"];
      return {
        name: h ? h.name : tr("Ten komputer"),
        sub: h ? h.url : tr("lokalny Docker"),
        isLocal: !h,
        isServer: !!h,
        on,
        ok: !!(check && check.ok),
        bad: !!(check && !check.ok),
        stateText: !check
          ? tr("sprawdzam…")
          : check.ok
            ? formatUsedCount(tr, check.containers)
            : h
              ? tr("brak połączenia")
              : tr("nie działa"),
        pick: () => {
          this.checkSeq += 1;
          this.setState({ hostMenuOpen: false });
          if (!on) actions.pickHost(h ? h.id : null);
        },
      };
    });
    const hostName = host ? host.name : tr("Ten komputer");

    return {
      hosts: hostRows,
      hostMenuOpen: s.hostMenuOpen,
      hostName,
      hostUrl: host ? host.url : "",
      hostAria: tr("Serwer Dockera: {name}", { name: hostName }),
      isLocal: !host,
      isRemote: !!host,
      overSsh: engineOn && !!host && host.url.startsWith("ssh://"),
      overTcp: engineOn && !!host && host.url.startsWith("tcp://"),
      remoteOff: engineOff && !!host,
      retrying: s.retrying,
      retryLabel: host ? tr("Spróbuj ponownie") : tr("Odśwież stan"),
      loadingText: host ? tr("Łączę z serwerem {name}…", { name: host.name }) : tr("Wczytuję stan Dockera…"),
      form,
      toggleHostMenu: () => {
        const open = !this.state.hostMenuOpen;
        this.setState({ hostMenuOpen: open, headerMenuOpen: false, openMenuId: null });
        if (open) this.checkHosts();
      },
      addHost: () => this.openHostForm(null),
      editHost: () => this.openHostForm(host),
      askRemoveHost: () => this.openDialog({ type: "remove-host" }),
      confirmRemoveHost: async () => {
        if (!host) return;
        this.closeDialog();
        try {
          await actions.removeHost(host.id);
          toast(tr("Usunięto serwer {name} z listy.", { name: host.name }));
        } catch (e) {
          toast(tr("Błąd: {e}", { e: this.errorText(e) }));
        }
      },
      confirmAction: () => {
        if (!dlgState || dlgState.type !== "confirm") return;
        this.closeDialog();
        if (dlgState.act === "deploy") {
          if (!host || host.id !== dlgState.hostId) return;
          void this.runGroupAction(dlgState.name, () => actions.deploy(dlgState.name, dlgState.path));
          return;
        }
        void this.runAction(dlgState.act, dlgState.id, dlgState.name);
      },
      showAccess: !host && groups.length > 0,
      hasOpenMenu: !!(s.headerMenuOpen || s.hostMenuOpen || s.openMenuId),
      previewOpen,
      previewUrl,
      previewBack: () => void actions.previewNav("back"),
      previewForward: () => void actions.previewNav("forward"),
      previewReload: () => void actions.previewNav("reload"),
      previewExternal: () => void actions.previewExternal(previewUrl),
      previewClose: () => void actions.previewClose(),
      isLoading,
      engineOn,
      engineOff,
      engineChipCls,
      engineDotCls,
      engineChipText,
      engineOffTitle,
      engineOffDesc,
      headerMenuOpen: s.headerMenuOpen,
      res,
      tabs,
      isTabContainers: s.tab === "containers",
      isTabImages: s.tab === "images",
      isTabVolumes: s.tab === "volumes",
      isTabNetworks: s.tab === "networks",
      groups,
      hasGroups: groups.length > 0,
      noGroups: groups.length === 0,
      accessProjects,
      imgAllOn: s.imgFilter === "all",
      imgUnusedOn: s.imgFilter === "unused",
      imgAllLabel: `${tr("Wszystkie")} (${snapshot.images.length})`,
      imgUnusedLabel: `${tr("Nieużywane")} (${unusedImages.length})`,
      images,
      imagesEmpty: images.length === 0,
      volumes,
      volumesEmpty: volumes.length === 0,
      networks,
      networksEmpty: networks.length === 0,
      logsOpen: !!logTarget,
      logInfo,
      logFilter: s.logFilter,
      logFollow: s.logFollow,
      logBodyCls: s.logFollow ? "dkr-log-body is-follow" : "dkr-log-body",
      logLines: orderedLogs,
      logEmpty: orderedLogs.length === 0,
      logEmptyText,
      logStreamStatus: s.logsLoading
        ? tr("Ładuję logi…")
        : s.logFollow
          ? tr("Strumień na żywo · docker logs -f")
          : tr("Śledzenie wstrzymane"),
      hasPausedLogs: s.pausedLogs.length > 0,
      pausedLogsLabel: tr("Nowe linie: {n} · wznów", { n: s.pausedLogs.length }),
      logCountText: tr("{shown} z {total} linii", { shown: orderedLogs.length, total: s.logsRaw.length }),
      dlg,
      keys: (e) => {
        if (e.key === "Enter" && dlg.isHostForm && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          void this.saveHost();
        } else if (e.key === "Escape") {
          if (this.state.dlg) {
            e.stopPropagation();
            this.closeDialog();
          } else if (this.state.logsTarget) {
            e.stopPropagation();
            this.closeLogsDrawer();
          } else if (this.state.headerMenuOpen || this.state.hostMenuOpen || this.state.openMenuId) {
            e.stopPropagation();
            this.setState({ headerMenuOpen: false, hostMenuOpen: false, openMenuId: null });
          }
        }
      },
      stop: (e) => e.stopPropagation(),
      closeMenus: () => this.setState({ headerMenuOpen: false, hostMenuOpen: false, openMenuId: null }),
      closeDlg: () => this.closeDialog(),
      toggleHeaderMenu: () =>
        this.setState((st) => ({ headerMenuOpen: !st.headerMenuOpen, hostMenuOpen: false, openMenuId: null })),
      refreshHost: () => {
        this.setState({ headerMenuOpen: false, retrying: true });
        void actions.refresh().then((ok) => {
          this.setState({ retrying: false });
          if (ok) toast(tr("Odświeżono stan Dockera."));
        });
      },
      openUnusedFromMenu: () => {
        this.setState({ headerMenuOpen: false, tab: "images", imgFilter: "unused" });
      },
      showAllImages: () => this.setState({ imgFilter: "all" }),
      showUnusedImages: () => this.setState({ imgFilter: "unused" }),
      closeLogs: () => this.closeLogsDrawer(),
      onLogFilter: (e) => this.setState({ logFilter: e.target.value }),
      toggleLogFollow: () => {
        this.setState((st) => {
          const nextFollow = !st.logFollow;
          if (!nextFollow) return { logFollow: false };
          return {
            logFollow: true,
            pausedLogs: [],
            logsRaw: st.pausedLogs.length ? [...st.logsRaw, ...st.pausedLogs].slice(-MAX_LOGS) : st.logsRaw,
          };
        });
      },
      resumeLogFollow: () => {
        this.setState((st) => ({
          logFollow: true,
          pausedLogs: [],
          logsRaw: [...st.logsRaw, ...st.pausedLogs].slice(-MAX_LOGS),
        }));
      },
      copyLogs: () => {
        if (!matchedLogs.length) {
          toast(tr("Brak logów do skopiowania."));
          return;
        }
        const txt = matchedLogs.map((ln) => ln.raw).join("\n");
        this.copyText(txt, tr("Skopiowano {n} linii logów.", { n: matchedLogs.length }));
      },
      clearLogs: () => {
        this.setState({ logsRaw: [], pausedLogs: [] });
        toast(tr("Wyczyszczono logi."));
      },
      askClaudeFromDrawer: () => {
        if (!logTarget) return;
        toast(tr("Przejdź do Rozmowy i wklej ostatnie logi kontenera {name}.", { name: logTarget.name }));
        this.closeLogsDrawer();
        go("rozmowa");
      },
      confirmRemoveContainer: async () => {
        if (!dlgState || dlgState.type !== "remove-container" || dlgState.running) return;
        const { id, name } = dlgState;
        if (this.state.logsTarget && this.state.logsTarget.id === id) {
          this.stopStream();
          this.setState({ logsTarget: null, logsRaw: [], pausedLogs: [] });
        }
        this.closeDialog();
        await this.runContainerAction(
          id,
          () => actions.removeContainer(id),
          tr("Usunięto kontener {name}.", { name }),
        );
      },
    };
  }
}
