// @ts-nocheck -- logic ported from Pliki.dc.html (mockup runtime contract); data and actions come from props (routes/files.tsx, filesModel.ts).
import { DCLogic } from "@/dc/logic";
import { listMotion } from "@desk2/ui";
import { dropFileDraft, fileDraft, fileDraftsIn, fileDraftSaved, keepFileDraft, sameText } from "@/lib/fileDrafts";
import {
  HOME_URL,
  ORDERS_URL,
  buildLocalHits,
  buildTreeNodes,
  classifyFile,
  fileExt,
  fileName,
  filterTreeNodes,
  findFirstMatchLine,
  iconForExt,
  isEditableKind,
  isNativePreviewKind,
  mergeDirEntries,
  normalizePreviewUrl,
  parseDelimitedRows,
  parseMarkdownBlocks,
  putBufferSource,
  stepBufferHistory,
  tokenizeLine,
} from "../filesModel";

const ELEMENTS = {
  brand: { tag: '<div class="brand">', selector: ".site .brand", styles: "display: flex; gap: 8px; align-items: center;" },
  link: { tag: '<button class="page-link">', selector: ".site .page-link", styles: "height: 28px; padding: 0 10px;" },
  title: { tag: "<h1>", selector: ".hero h1", styles: "font-size: 24px; line-height: 32px;" },
  lead: { tag: "<p>", selector: ".hero p", styles: "font-size: 13px; color: var(--fg-muted);" },
  email: { tag: '<input type="email">', selector: '.hero input[type="email"]', styles: "padding: 12px; font-size: 14px;" },
  password: { tag: '<input type="password">', selector: '.hero input[type="password"]', styles: "padding: 12px; font-size: 14px;" },
  cta: { tag: '<button class="cta">', selector: ".hero .cta", styles: "background: var(--accent); padding: 12px 20px; border-radius: 8px;" },
};

function isReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const isDirtyBuffer = (buf) => !!buf && !sameText(buf.source, buf.saved);

/** The tabs of the files with changes that are not saved. The last one is read and shown by `showUnsaved`. */
const unsavedTabs = (projectPath) => fileDraftsIn(projectPath).map((d) => d.rel);

export class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.alive = true;
    this.loadTimer = null;
    this.searchTimer = null;
    this.searchSeq = 0;
    this.fileSeq = 0;
    this.scrollRoot = null;
    this.treeRef = listMotion(".entry");
    this.tabsEl = null;
    this.tabsRef = (el) => { this.tabsEl = el; };
    this.shownTab = "";
    this.lastProject = props.projectPath || "";
    this.lastNativeKey = "";
    this.state = {
      query: "",
      expanded: {},
      loadedDirs: {},
      extraPaths: [],
      tabs: unsavedTabs(this.lastProject),
      current: "",
      selected: "",
      buffers: {},
      absPaths: {},
      editing: {},
      /** Files that have another text on the disk than the one their edit began from. */
      changed: {},
      /** The tab that asks what to do with its changes. */
      closing: "",
      fileLoading: false,
      fileError: "",
      saving: false,
      recentOpen: true,
      menu: "",
      mx: 0,
      my: 0,
      focusLine: 0,
      pendingSearchTerm: "",
      searchHits: [],
      searching: false,
      history: [HOME_URL],
      address: HOME_URL,
      design: false,
      inspected: "",
      password: false,
      loading: false,
      webError: "",
    };
  }

  componentDidMount() {
    this.alive = true;
    this.showUnsaved();
  }

  /** An edit that was left opens again, with the text that was not saved (M-42). */
  showUnsaved() {
    const last = this.state.current ? "" : unsavedTabs(this.lastProject).at(-1);
    if (last) void this.openFile(last, true);
  }

  /** Every change of a text goes through here, so that it is kept outside this screen too. */
  changeBuffer(path, change) {
    const buf = this.state.buffers[path];
    if (!buf) return;
    const next = change(buf);
    this.setState((s) => ({ buffers: { ...s.buffers, [path]: next } }));
    keepFileDraft(this.lastProject, path, next.source, next.saved);
  }

  componentWillUnmount() {
    this.alive = false;
    clearTimeout(this.loadTimer);
    clearTimeout(this.searchTimer);
    this.props.actions?.closeNativePreview?.();
  }

  componentDidUpdate() {
    const projectPath = this.props.projectPath || "";
    if (projectPath !== this.lastProject) {
      this.lastProject = projectPath;
      this.lastNativeKey = "";
      this.searchSeq += 1;
      this.fileSeq += 1;
      clearTimeout(this.searchTimer);
      clearTimeout(this.loadTimer);
      this.props.actions?.hideNativePreview?.();
      this.setState({
        query: "",
        expanded: {},
        loadedDirs: {},
        extraPaths: [],
        tabs: unsavedTabs(projectPath),
        current: "",
        selected: "",
        buffers: {},
        absPaths: {},
        editing: {},
        changed: {},
        closing: "",
        fileLoading: false,
        fileError: "",
        saving: false,
        menu: "",
        focusLine: 0,
        pendingSearchTerm: "",
        searchHits: [],
        searching: false,
        history: [HOME_URL],
        address: HOME_URL,
        design: false,
        inspected: "",
        password: false,
        loading: false,
        webError: "",
      });
      this.showUnsaved();
      return;
    }

    // The tabs are one row that scrolls: the open one is always in sight.
    if (this.shownTab !== this.state.current) {
      this.shownTab = this.state.current;
      this.tabsEl?.querySelector?.('.open-tab[aria-current="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }

    if (this.scrollRoot) {
      const root = this.scrollRoot;
      this.scrollRoot = null;
      const hit = root.querySelector(".target");
      if (hit) hit.scrollIntoView({ block: "center" });
      else {
        const panel = root.querySelector(".viewer .scroll, .viewer .code");
        if (panel) panel.scrollTop = 0;
      }
    }

    this.syncNativePreview();
  }

  syncNativePreview() {
    const actions = this.props.actions;
    if (!actions || !this.props.isTauri) return;
    const s = this.state;
    const cur = s.current;
    const isWeb = cur === HOME_URL;
    const isNativeFile = !!cur && !isWeb && !s.editing[cur] && isNativePreviewKind(classifyFile(cur));
    const shouldShow = !s.menu && !s.fileLoading && (isWeb || isNativeFile);

    if (!shouldShow) {
      if (this.lastNativeKey !== "") {
        this.lastNativeKey = "";
        actions.hideNativePreview();
      }
      return;
    }

    if (isWeb) {
      const url = normalizePreviewUrl(s.history[s.history.length - 1] || HOME_URL);
      if (!url) return;
      const key = `url:${url}`;
      if (this.lastNativeKey === key) return;
      this.lastNativeKey = key;
      actions
        .showNativeUrl(url)
        .then((shown) => {
          if (!this.alive || this.lastNativeKey !== key) return;
          if (shown) this.setState({ webError: "" });
        })
        .catch((e) => {
          if (!this.alive || this.lastNativeKey !== key) return;
          this.setState({ webError: String(e) });
        });
      return;
    }

    const key = `file:${this.props.projectPath}:${cur}`;
    if (this.lastNativeKey === key) return;
    this.lastNativeKey = key;
    actions
      .showNativeFile(cur)
      .then(() => {
        if (!this.alive || this.lastNativeKey !== key) return;
        this.setState({ fileError: "" });
      })
      .catch((e) => {
        if (!this.alive || this.lastNativeKey !== key) return;
        this.setState({ fileError: String(e) });
      });
  }

  notify(message) {
    const toast = this.props.toast || (() => {});
    toast(message);
  }

  allPaths() {
    let paths = [...(this.props.files || [])];
    for (const entry of this.state.extraPaths) {
      paths = mergeDirEntries(paths, entry.dir, entry.children);
    }
    return paths;
  }

  scheduleContentSearch(rawQuery) {
    clearTimeout(this.searchTimer);
    const trimmed = rawQuery.trim();
    if (!trimmed.startsWith("?")) {
      this.searchSeq += 1;
      this.setState({ searchHits: [], searching: false });
      return;
    }
    const term = trimmed.slice(1).trim();
    if (!term) {
      this.searchSeq += 1;
      this.setState({ searchHits: [], searching: false });
      return;
    }
    const seq = ++this.searchSeq;
    this.setState({ searching: true });
    this.searchTimer = setTimeout(async () => {
      try {
        const matchedFiles = await this.props.actions.searchContent(term);
        if (!this.alive || seq !== this.searchSeq) return;
        const hits = [];
        for (const p of matchedFiles) {
          const buf = this.state.buffers[p];
          if (buf) {
            const local = buildLocalHits(p, buf.source, term, 3);
            if (local.length) {
              hits.push(...local);
              continue;
            }
          }
          hits.push({
            path: p,
            line: 0,
            location: p,
            snippet: this.tr("Dopasowanie w treści"),
          });
        }
        this.setState({ searchHits: hits, searching: false });
      } catch (e) {
        if (!this.alive || seq !== this.searchSeq) return;
        this.setState({ searching: false });
        this.notify(this.tr("Błąd wyszukiwania: {e}", { e: String(e) }));
      }
    }, 200);
  }

  async openFile(path, edit, line = 0, searchTerm = "", event = null) {
    const seq = ++this.fileSeq;
    const root = event && event.currentTarget && event.currentTarget.closest(".dc-files");
    if (root) this.scrollRoot = root;

    if (path === HOME_URL) {
      this.setState((s) => ({
        tabs: s.tabs.includes(path) ? s.tabs : [...s.tabs, path],
        current: path,
        menu: "",
        focusLine: 0,
        fileError: "",
        fileLoading: false,
        password: false,
        inspected: "",
      }));
      return;
    }

    this.props.actions?.recordRecent?.(path);
    const kind = classifyFile(path);
    const isNative = isNativePreviewKind(kind);
    // A text that was not saved is shown in the editor, where it says so.
    if (!this.state.buffers[path] && fileDraft(this.lastProject, path)) edit = true;
    const editSource = kind === "html" && (edit ?? this.state.editing[path]);

    this.setState((s) => {
      const nextExpanded = { ...s.expanded };
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) {
        nextExpanded[parts.slice(0, i).join("/")] = true;
      }
      return {
        tabs: s.tabs.includes(path) ? s.tabs : [...s.tabs, path],
        current: path,
        selected: path,
        expanded: nextExpanded,
        editing: edit !== undefined ? { ...s.editing, [path]: edit && isEditableKind(kind) } : s.editing,
        menu: "",
        focusLine: line,
        pendingSearchTerm: searchTerm,
        fileError: "",
        fileLoading: false,
        password: false,
        inspected: "",
      };
    });

    if (isNative && !editSource) return;

    if (this.state.buffers[path]) {
      if (!line && searchTerm) {
        const hitLine = findFirstMatchLine(this.state.buffers[path].source, searchTerm);
        if (hitLine) this.setState({ focusLine: hitLine, pendingSearchTerm: "" });
      }
      return;
    }

    this.setState({ fileLoading: true });
    try {
      const result = await this.props.actions.readProjectFile(path, kind === "html");
      if (!this.alive || seq !== this.fileSeq) return;
      const hitLine = !line && searchTerm ? findFirstMatchLine(result.text, searchTerm) : line;
      const draft = fileDraft(this.lastProject, path);
      const other = !!draft && !sameText(draft.base, result.text) && !sameText(draft.source, result.text);
      const saved = other ? draft.base : result.text;
      if (draft && !other) keepFileDraft(this.lastProject, path, draft.source, saved);
      this.setState((s) => ({
        fileLoading: false,
        fileError: "",
        focusLine: s.current === path ? hitLine : s.focusLine,
        pendingSearchTerm: "",
        absPaths: { ...s.absPaths, [path]: result.absPath },
        buffers: {
          ...s.buffers,
          [path]: s.buffers[path] || { source: draft ? draft.source : result.text, saved, past: [], future: [] },
        },
        changed: { ...s.changed, [path]: other },
      }));
    } catch (e) {
      if (!this.alive || seq !== this.fileSeq) return;
      const draft = fileDraft(this.lastProject, path);
      if (draft) {
        // The file is gone, but the text that was not saved is not.
        this.setState((s) => ({
          fileLoading: false,
          fileError: String(e),
          buffers: { ...s.buffers, [path]: { source: draft.source, saved: draft.base, past: [], future: [] } },
        }));
        return;
      }
      this.setState((s) => ({
        fileLoading: false,
        fileError: String(e),
        editing: kind === "html" ? { ...s.editing, [path]: false } : s.editing,
      }));
    }
  }

  /** The cross of a tab: changes that are not saved ask first. */
  askCloseTab(path) {
    const buf = this.state.buffers[path];
    if (buf ? isDirtyBuffer(buf) : fileDraft(this.lastProject, path)) this.setState({ closing: path, menu: "" });
    else this.closeTab(path);
  }

  /** The file is read from the disk again. */
  discard(path) {
    dropFileDraft(this.lastProject, path);
    this.setState((s) => {
      const { [path]: _buffer, ...buffers } = s.buffers;
      return { buffers, changed: { ...s.changed, [path]: false }, editing: { ...s.editing, [path]: false } };
    });
  }

  async saveAndClose(path) {
    // A tab that has not been shown since the start has only its draft: it is read first.
    if (!this.state.buffers[path]) await this.openFile(path, true);
    if (await this.saveFile(path)) this.closeTab(path);
    else if (this.alive) this.setState({ closing: "" });
  }

  closeTab(path) {
    if (path === this.state.current) this.fileSeq += 1;
    if (path === HOME_URL) {
      clearTimeout(this.loadTimer);
      this.lastNativeKey = "";
      this.props.actions?.hideNativePreview?.();
    }
    this.setState((s) => {
      const tabs = s.tabs.filter((t) => t !== path);
      const idx = Math.min(tabs.length - 1, s.tabs.indexOf(path));
      const nextCurrent = path === s.current ? tabs[idx] || "" : s.current;
      return {
        tabs,
        current: nextCurrent,
        closing: s.closing === path ? "" : s.closing,
        menu: "",
        focusLine: 0,
        fileError: "",
        fileLoading: path === s.current ? false : s.fileLoading,
        ...(path === HOME_URL
          ? { history: [HOME_URL], address: HOME_URL, design: false, inspected: "", password: false, loading: false, webError: "" }
          : {}),
      };
    });
  }

  async toggleFolder(node, isExpanded) {
    if (!isExpanded && node.lazy && !this.state.loadedDirs[node.path]) {
      try {
        const children = await this.props.actions.loadDir(node.path);
        if (!this.alive) return;
        this.setState((s) => ({
          selected: node.path,
          loadedDirs: { ...s.loadedDirs, [node.path]: true },
          extraPaths: [...s.extraPaths, { dir: node.path, children }],
          expanded: { ...s.expanded, [node.path]: true },
          menu: "",
        }));
        return;
      } catch (e) {
        this.notify(this.tr("Nie udało się otworzyć folderu: {e}", { e: String(e) }));
        return;
      }
    }
    this.setState((s) => ({
      selected: node.path,
      expanded: { ...s.expanded, [node.path]: !isExpanded },
      menu: "",
    }));
  }

  saveCurrent() {
    return this.saveFile(this.state.current);
  }

  /** Whether the text is on the disk. `over`: the person knows that the file has another text by now and wants this one. */
  async saveFile(path, over = false) {
    const projectPath = this.props.projectPath;
    const buf = this.state.buffers[path];
    if (!path || path === HOME_URL || !buf || this.state.saving) return false;
    this.setState({ saving: true });
    try {
      const absPath = this.state.absPaths[path];
      const written = await this.props.actions.saveProjectFile(path, absPath, buf.source, over ? undefined : buf.saved);
      if (written !== false) fileDraftSaved(projectPath, path, buf.source);
      if (!this.alive || this.props.projectPath !== projectPath) return written !== false;
      if (written === false) {
        this.setState((s) => ({ saving: false, changed: { ...s.changed, [path]: true } }));
        this.notify(this.tr("Nie zapisano: {name} zmienił się na dysku.", { name: fileName(path) }));
        return false;
      }
      this.setState((s) => ({
        saving: false,
        changed: { ...s.changed, [path]: false },
        buffers: {
          ...s.buffers,
          [path]: s.buffers[path] ? { ...s.buffers[path], saved: buf.source } : undefined,
        },
      }));
      this.notify(this.tr("Zapisano {name}", { name: fileName(path) }));
      // What was typed while it was being saved is not on the disk.
      return !isDirtyBuffer(this.state.buffers[path]);
    } catch (e) {
      if (!this.alive || this.props.projectPath !== projectPath) return false;
      this.setState({ saving: false });
      this.notify(this.tr("Nie udało się zapisać: {e}", { e: String(e) }));
      return false;
    }
  }

  loadWeb(changes = {}) {
    clearTimeout(this.loadTimer);
    const instant = isReducedMotion();
    this.setState({ ...changes, loading: !instant, password: false, inspected: "", webError: "" });
    if (!instant) this.loadTimer = setTimeout(() => { if (this.alive) this.setState({ loading: false }); }, 600);
  }

  visitUrl(url) {
    this.lastNativeKey = "";
    const history = this.state.history;
    this.loadWeb({
      address: url,
      history: history[history.length - 1] === url ? history : [...history, url],
    });
  }

  inspectElement(event) {
    if (!this.state.design) return;
    const target = event.target.closest("[data-inspect]");
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    this.setState({ inspected: target.getAttribute("data-inspect") || "", password: false });
  }

  renderVals() {
    const s = this.state;
    const projects = this.props.projects || [];
    const projectPath = this.props.projectPath || "";
    const activeProject = projects.find((p) => p.path === projectPath) || null;
    const projectName = activeProject ? activeProject.name : fileName(projectPath) || "—";
    const isTauri = !!this.props.isTauri;
    const actions = this.props.actions;

    const allPaths = this.allPaths();
    const availableFiles = new Set(allPaths.filter((p) => !p.endsWith("/")));
    const nodes = buildTreeNodes(allPaths);
    const q = s.query.trim();
    const byContent = q.startsWith("?");
    const term = byContent ? q.slice(1).trim() : q;

    const visibleNodes = filterTreeNodes(nodes, s.expanded, s.query);
    const entries = visibleNodes.map((n) => {
      const buf = s.buffers[n.path];
      const expanded = n.folder && (!!term || !!s.expanded[n.path]);
      const iconInfo = n.folder ? { color: "", icon: "" } : iconForExt(fileExt(n.path));
      return {
        ...n,
        file: !n.folder,
        color: iconInfo.color,
        icon: iconInfo.icon,
        expanded,
        angle: expanded ? "90deg" : "0deg",
        selected: s.selected === n.path,
        menu: s.menu === n.path,
        active: n.path === s.current,
        pad: `${n.parents.length * 16 + (n.folder ? 8 : 28)}px`,
        dirty: buf ? isDirtyBuffer(buf) : !n.folder && !!fileDraft(projectPath, n.path),
        actionsAria: this.tr("Akcje folderu {path}", { path: n.path }),
        pick: (e) => {
          if (!n.folder) {
            void this.openFile(n.path, false, 0, "", e);
            return;
          }
          void this.toggleFolder(n, expanded);
        },
        edit: (e) => {
          if (!n.folder) void this.openFile(n.path, true, 0, "", e);
        },
        actions: (e) => {
          e.stopPropagation();
          const btn = e.currentTarget;
          const root = btn.closest(".dc-files").getBoundingClientRect();
          const pos = btn.getBoundingClientRect();
          this.setState({
            selected: n.path,
            menu: s.menu === n.path ? "" : n.path,
            mx: Math.max(6, Math.min(root.width - 254, pos.left - root.left + 4)),
            my: Math.max(6, Math.min(root.height - 170, pos.bottom - root.top + 4)),
          });
        },
      };
    });

    const hits = s.searchHits.map((hit) => ({
      location: hit.location,
      snippet: hit.snippet,
      tooltip: `${hit.location} — ${hit.snippet}`,
      open: (e) => void this.openFile(hit.path, false, hit.line, term, e),
      edit: (e) => void this.openFile(hit.path, true, hit.line, term, e),
    }));

    const recentList = (this.props.recentFiles || []).filter((p) => p && p !== HOME_URL);
    const recentItems = recentList.map((p) => ({
      path: p,
      name: fileName(p),
      active: p === s.current,
      ...iconForExt(fileExt(p)),
      open: (e) => void this.openFile(p, undefined, 0, "", e),
    }));

    const tabs = s.tabs.map((p) => {
      const buf = s.buffers[p];
      const name = p === HOME_URL ? HOME_URL : fileName(p);
      return {
        path: p,
        name,
        active: p === s.current,
        dirty: buf ? isDirtyBuffer(buf) : !!fileDraft(projectPath, p),
        closeAria: this.tr("Zamknij {name}", { name }),
        ...iconForExt(p === HOME_URL ? "web" : fileExt(p)),
        select: (e) => void this.openFile(p, undefined, 0, "", e),
        close: () => this.askCloseTab(p),
      };
    });

    const cur = s.current;
    const isWeb = cur === HOME_URL;
    const webPortLive = Array.isArray(this.props.listeningPorts) && this.props.listeningPorts.includes(5173);
    const fileOpen = !!cur && !isWeb;
    const kind = fileOpen ? classifyFile(cur) : "text";
    const editable = fileOpen && isEditableKind(kind);
    const buf = fileOpen ? s.buffers[cur] : null;
    const source = buf ? buf.source : "";
    const editing = editable && !!s.editing[cur] && !!buf;
    const isNativeFile = fileOpen && isNativePreviewKind(kind);
    const activeIconInfo = iconForExt(fileExt(cur));

    const lines =
      fileOpen && !editing && !s.fileLoading && (kind === "code" || kind === "text")
        ? source.split(/\r?\n/).map((line, i) => ({
            n: i + 1,
            parts: tokenizeLine(line),
            extra: s.focusLine === i + 1 ? "target" : "",
          }))
        : [];

    const blocks =
      fileOpen && !editing && !s.fileLoading && kind === "markdown"
        ? parseMarkdownBlocks(source, cur, availableFiles).map((b) => {
            if (b.paragraph && b.pieces) {
              return {
                ...b,
                pieces: b.pieces.map((pc) => ({
                  ...pc,
                  follow: (e) => {
                    e.preventDefault();
                    if (pc.to) void this.openFile(pc.to, false, 0, "", e);
                  },
                })),
              };
            }
            if (b.check && b.lineIndex !== undefined) {
              const idx = b.lineIndex;
              return {
                ...b,
                toggle: () => {
                  const arr = source.split(/\r?\n/);
                  arr[idx] = arr[idx].replace(/\[([ xX ])\]/, (_, mark) => (mark === " " ? "[x]" : "[ ]"));
                  this.changeBuffer(cur, (b) => putBufferSource(b, arr.join("\n")));
                },
              };
            }
            return b;
          })
        : [];

    const csvParsed =
      fileOpen && !editing && !s.fileLoading && (kind === "csv" || kind === "tsv")
        ? parseDelimitedRows(source, kind === "tsv" ? "\t" : ",")
        : [];
    const csvHeaders = csvParsed[0] || [];
    const csvRows = csvParsed.slice(1).map((cells) => ({
      cells: cells.map((c) => ({ ...c, plain: !c.isBadge })),
    }));

    const closeMenu = () => this.setState({ menu: "" });
    const url = s.history[s.history.length - 1] || HOME_URL;
    const isLoginDemo = !url.toLowerCase().includes("zamowienia") && !url.toLowerCase().includes("orders");
    const inspected = s.inspected;
    const picked = { [inspected]: true };
    const element = ELEMENTS[inspected] || ELEMENTS.title;
    const otherPage = () => {
      if (!s.design) this.visitUrl(isLoginDemo ? ORDERS_URL : HOME_URL);
    };
    const openBrave = () => {
      const target = normalizePreviewUrl(url) || `http://${HOME_URL}`;
      void actions.openExternal(target);
      this.notify(this.tr("Otwieram w Brave; gdy go nie ma, w Chrome"));
      this.setState({ password: false });
    };

    const isDirty = isDirtyBuffer(buf);
    const lineCountText = this.tr("Wiersze · {n} · UTF-8", { n: source.split(/\r?\n/).length });

    return {
      project: projectPath,
      projectName,
      projectOptions: projects.map((p) => ({ path: p.path, name: p.name })),
      changeProject: (e) => actions.pickProject(e.target.value),
      treeSourceHint: activeProject?.isGit
        ? this.tr("z git ls-files, bez node_modules")
        : this.tr("drzewo folderu projektu"),
      query: s.query,
      search: (e) => {
        const val = e.target.value;
        this.setState({ query: val, menu: "" });
        this.scheduleContentSearch(val);
      },
      filterKey: (e) => {
        if (e.key === "Escape") {
          this.setState({ query: "", searchHits: [], searching: false });
        } else if (e.key === "Enter") {
          if (hits.length) hits[0].open(e);
          else {
            const first = entries.find((x) => x.file);
            if (first) first.pick(e);
          }
        }
      },
      byContent,
      treeRef: this.treeRef,
      tabsRef: this.tabsRef,
      hits,
      searchStatus: s.searching ? this.tr("Szukam…") : String(hits.length),
      hasRecent: recentItems.length > 0,
      recentOpen: s.recentOpen,
      recentCount: String(recentItems.length),
      recentItems,
      toggleRecent: () => this.setState((st) => ({ recentOpen: !st.recentOpen })),
      entries,
      loadingFiles: !!this.props.filesLoading,
      emptySearch: !this.props.filesLoading && !hits.length && !entries.length && !s.searching,
      emptyHint: !projectPath
        ? this.tr("Dodaj lub wybierz projekt w Sesjach.")
        : byContent && !term
          ? this.tr("Po znaku ? wpisz fragment treści.")
          : this.tr("Brak pasujących plików."),
      folderMenu: !!s.menu,
      folderPath: s.menu,
      menuX: `${s.mx}px`,
      menuY: `${s.my}px`,
      outside: (e) => {
        if (s.menu && !e.target.closest("[data-folder-action]")) closeMenu();
      },
      addFolder: () => {
        const target = s.menu;
        closeMenu();
        void actions.sendToSession(target);
      },
      terminal: () => {
        const target = s.menu;
        closeMenu();
        void actions.openTerminalInFolder(target);
      },
      finder: () => {
        const target = s.menu;
        closeMenu();
        void actions.reveal(target);
      },
      tabs,
      closing: !!s.closing,
      closingText: this.tr("{name} ma niezapisane zmiany.", { name: fileName(s.closing) }),
      closeSaved: () => void this.saveAndClose(s.closing),
      closeDiscarded: () => {
        this.discard(s.closing);
        this.closeTab(s.closing);
      },
      closeNot: () => this.setState({ closing: "" }),
      changedOnDisk: fileOpen && isDirty && !!s.changed[cur],
      saveMine: () => void this.saveFile(cur, true),
      takeDisk: () => {
        this.discard(cur);
        void this.openFile(cur, true);
      },
      noTabs: !tabs.length,
      emptyStateText: projectPath
        ? this.tr("Wybierz plik z drzewa lub otwórz stronę projektu.")
        : this.tr("Dodaj lub wybierz projekt w Sesjach."),
      path: cur,
      fileOpen,
      fileLoading: fileOpen && s.fileLoading,
      hasFileError: fileOpen && !!s.fileError,
      fileError: s.fileError,
      saving: s.saving,
      editable: editable && (!!buf || (kind === "html" && isTauri)),
      editing,
      previewing: !editing,
      editTitle: editing ? this.tr("Pokaż podgląd") : this.tr("Edytuj plik"),
      editLabel: editing ? this.tr("Podgląd") : this.tr("Edytuj"),
      editAria: this.tr("Edytuj {path}", { path: cur }),
      toggleEdit: () => {
        if (kind === "html") return this.openFile(cur, !editing);
        this.setState((st) => ({ editing: { ...st.editing, [cur]: !st.editing[cur] } }));
      },
      undo: () => {
        this.changeBuffer(cur, (b) => stepBufferHistory(b, true));
      },
      redo: () => {
        this.changeBuffer(cur, (b) => stepBufferHistory(b, false));
      },
      save: () => void this.saveCurrent(),
      noUndo: !buf || !buf.past.length,
      noRedo: !buf || !buf.future.length,
      source,
      editText: (e) => {
        const next = e.target.value;
        this.changeBuffer(cur, (b) => putBufferSource(b, next));
      },
      editState: isDirty ? this.tr("Niezapisane zmiany") : this.tr("Zapisano"),
      lineCount: lineCountText,
      openExternalEditor: () => void actions.openInEditor(cur),
      revealFile: () => void actions.reveal(cur),
      sendFile: () => void actions.sendToSession(cur),
      markdown: fileOpen && !editing && !s.fileLoading && kind === "markdown",
      blocks,
      code: fileOpen && !editing && !s.fileLoading && (kind === "code" || kind === "text"),
      lines,
      selPath: fileOpen ? cur : "",
      fileLabel: fileExt(cur).toUpperCase() || this.tr("Plik tekstowy"),
      csv: fileOpen && !editing && !s.fileLoading && (kind === "csv" || kind === "tsv"),
      csvTitle: fileName(cur),
      csvHeaders,
      csvRows,
      csvCount: this.tr("Wiersze · {n}", { n: csvRows.length }),
      nativeFile: fileOpen && !editing && !s.fileLoading && isNativeFile,
      showNativePlaceholder: !isTauri || !!s.fileError,
      activeIcon: activeIconInfo.icon,
      nativeFallbackHint: isTauri
        ? this.tr("Nie udało się otworzyć podglądu w panelu.")
        : this.tr("Podgląd binarny (obraz/PDF/HTML) działa w aplikacji desktopowej Desk."),
      web: isWeb,
      webPortLive,
      webAria: webPortLive ? `${this.tr("Otwórz localhost:5173")}, ${this.tr("działa")}` : this.tr("Otwórz localhost:5173"),
      nativeWeb: isWeb && isTauri,
      demoWeb: isWeb && !isTauri,
      hasWebError: !!s.webError,
      webError: s.webError,
      openWeb: (e) => void this.openFile(HOME_URL, undefined, 0, "", e),
      loading: s.loading,
      address: s.address,
      typeAddress: (e) => this.setState({ address: e.target.value }),
      navigate: (e) => {
        if (e.key === "Escape") {
          this.setState({ address: url });
          return;
        }
        if (e.key !== "Enter") return;
        e.preventDefault();
        const normalized = normalizePreviewUrl(s.address);
        if (!normalized) {
          this.notify(this.tr("Podaj poprawny adres URL."));
          return;
        }
        this.visitUrl(normalized.replace(/^https?:\/\//i, ""));
      },
      noBack: s.history.length < 2,
      back: () => {
        if (isTauri) {
          void actions.previewNav("back");
          return;
        }
        if (s.history.length > 1) {
          this.loadWeb({ history: s.history.slice(0, -1), address: s.history[s.history.length - 2] });
        }
      },
      reload: () => {
        if (isTauri) {
          void actions.previewNav("reload");
          return;
        }
        this.loadWeb({ address: url });
      },
      brave: openBrave,
      login: isLoginDemo,
      dashboard: !isLoginDemo,
      otherPageName: isLoginDemo ? this.tr("Zamówienia") : this.tr("Logowanie"),
      otherPage,
      submit: (e) => {
        e.preventDefault();
        otherPage();
      },
      passwordNotice: (s.password || !!this.props.nativePasswordNotice) && !s.design,
      passwordFocus: () => {
        if (!s.design) this.setState({ password: true });
      },
      passwordBlur: (e) => {
        if (!e.relatedTarget || !e.relatedTarget.closest("[data-brave]")) this.setState({ password: false });
      },
      design: s.design,
      designClass: s.design ? "designing" : "",
      toggleDesign: () => this.setState({ design: !s.design, inspected: "", password: false }),
      picked,
      inspectTab: s.design ? 0 : -1,
      inspecting: !!inspected,
      element,
      inspectClick: (e) => this.inspectElement(e),
      inspectKey: (e) => {
        if (e.key === "Enter" || e.key === " ") this.inspectElement(e);
      },
      closeCard: () => this.setState({ inspected: "" }),
      sendToChat: () => {
        void actions.sendSelectorToChat(element.selector);
      },
      keys: (e) => {
        const k = e.key.toLowerCase();
        if (k === "escape") {
          if (s.menu) closeMenu();
          else if (s.closing) this.setState({ closing: "" });
          else if (inspected) this.setState({ inspected: "" });
          else if (isWeb && s.design) this.setState({ design: false });
          else if (editing) this.setState((st) => ({ editing: { ...st.editing, [cur]: false } }));
        }
        if (!e.metaKey && !e.ctrlKey) return;
        if (k === "s" && editable && buf) {
          e.preventDefault();
          void this.saveCurrent();
        }
        if (k === "z" && editing && e.target.tagName !== "INPUT") {
          e.preventDefault();
          this.changeBuffer(cur, (b) => stepBufferHistory(b, !e.shiftKey));
        }
      },
    };
  }
}
