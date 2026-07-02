// ============================================================
// Files — Pod inbox + Downloads + Shared (Phase 5, manifest §7)
// ============================================================
//
// Layout (manifest §7.2):
//
//   ┌─ sidebar ────────┬─ tab strip ──────────────────────────┐
//   │ Pods             │ ▶ Inbox  ▶ Downloads  ▶ Shared       │
//   │ ● Pod 02 ◉       ├──────────────────────────────────────┤
//   │ ○ Pod 04         │  Inbox + Downloads are pod-scoped    │
//   │                  │  Shared is account-scoped — sidebar  │
//   │                  │  is greyed out while Shared active   │
//   └──────────────────┴──────────────────────────────────────┘
//
// Sidebar lists state.agents only. Included pods (AIL pods) don't
// have an inbox dir — manifest §7.2 confirms scope is per-agent.
//
// Inbox uses POST /api/pod/{id}/run-streamed action=ls-inbox →
// useJobStream subscribes to the SSE log; lines render verbatim
// in a monospace pane. Auto-fires on tab mount + on pod switch.
//
// Downloads CTA → POST /api/files/open-downloads?pod=NN; daemon
// opens ~/Tytus/Downloads/pod-NN/ in Finder.
//
// Shared (manifest §7.5) — account-scoped: lists all bindings
// from /api/shared-folders/list, lets the user bind a new Mac
// folder via system picker + bucket name, sync-now via
// refresh pod credentials via run-streamed action=refresh-all.
//
// Hash deep-link: #/pod/02/files focuses pod 02 on mount via a
// once-only ref.

import {
  type FC,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Folder,
  FileText,
  RefreshCw,
  Loader2,
  ExternalLink,
  Inbox,
  Download,
  Upload,
  Copy as CopyIcon,
  MoveRight,
  AlertTriangle,
  Box,
  Rocket,
  FolderSync,
  FolderOpen,
  HardDriveDownload,
  Home,
  ChevronRight,
  ArrowUp,
  Search,
  Plus,
  Link as LinkIcon,
  Check,
  X,
  Pencil,
  Trash2,
} from "lucide-react";
import { useOS, useNotifications } from "@/hooks/useOSStore";
import { useDaemonClient } from "@/hooks/useDaemonClient";
import { useDaemonStateContext } from "@/hooks/useDaemonStateContext";
import { useJobStream } from "@/hooks/useJobStream";
import { useCurrentWindowArgs } from "@/hooks/useCurrentWindow";
import { navigate } from "@/lib/router";
import {
  buildFileOpenWithMenu,
  inboxLineToFilename,
  isMissingInboxDiagnostic,
} from "@/apps/fileManagerOpenWith";
import type {
  Agent,
  IncludedPod,
  Binding,
  FileListEntry,
  GaragetytusStatus,
  SharingDefaults,
  SharedFolderTargetStatus,
  SharedFolderTargetUpdate,
} from "@/types/daemon";
import type { DaemonClient } from "@/lib/daemon";
import {
  buildShareTargets,
  formatShareTargetsForPods,
  provisionedShareTargetIds,
  selectedTargetPodIds,
} from "@/apps/fileManagerSharing";
import type { ShareTargetOption } from "@/apps/fileManagerSharing";
import { useSelection } from "@/lib/selection";
import { registerShortcut } from "@/lib/shortcuts";
import { serializePayload } from "@/lib/dnd";
import { refFromDaemonPath, type FileRef } from "@/lib/files/fileRef";
import {
  emitSharedFoldersChanged,
  onSharedFoldersChanged,
} from "@/lib/sharedFoldersEvents";
import { useI18n } from "@/i18n";

type TabId = "browse" | "inbox" | "downloads" | "shared";

const displayAgentType = (agentType: string | null | undefined): string => {
  if (!agentType) return "agent";
  if (agentType === "nemoclaw" || agentType === "openclaw") return "OpenClaw";
  if (agentType === "hermes") return "Hermes";
  return agentType;
};

const agentIdentity = (agent: Pick<Agent, "id" | "route_id" | "pod_id">) =>
  agent.id || agent.route_id || agent.pod_id;

const FileManager: FC = () => {
  const { t } = useI18n();
  const { dispatch } = useOS();
  const client = useDaemonClient();
  const daemon = useDaemonStateContext();
  const windowArgs = useCurrentWindowArgs();
  const filesArgs = windowArgs?.files;
  const { addNotification } = useNotifications();

  const agents = useMemo(() => daemon.state?.agents ?? [], [daemon.state]);
  const included = useMemo(() => daemon.state?.included ?? [], [daemon.state]);

  // Selected pod — defaults to first allocated agent. Cleared if
  // the agent disappears (e.g. revoked from another surface).
  const [selectedPodId, setSelectedPodId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>("browse");

  // Tray route consumer — fires once per nonce/full route when the shell
  // dispatches `#/pod/NN/files`.
  const consumedHashRef = useRef<Set<string>>(new Set());
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!filesArgs?.podId) return;
    const key = `${windowArgs?.routeNonce ?? "no-nonce"}:${filesArgs.podId}:${filesArgs.tab ?? "inbox"}`;
    if (consumedHashRef.current.has(key)) return;
    consumedHashRef.current.add(key);
    const routeAgent = agents.find(
      (a) => agentIdentity(a) === filesArgs.podId || a.pod_id === filesArgs.podId,
    );
    if (agents.length > 0 && !routeAgent) {
      addNotification({
        appId: "filemanager",
        appName: "Files",
        appIcon: "Folder",
        title: `Pod ${filesArgs.podId} not found`,
        message: "This tray route no longer matches an allocated pod.",
        isRead: false,
      });
      return;
    }
    setSelectedPodId(routeAgent ? agentIdentity(routeAgent) : filesArgs.podId);
    setActiveTab(filesArgs.tab ?? "browse");
  }, [addNotification, agents, filesArgs, windowArgs?.routeNonce]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Auto-pick first agent when none selected, and prune selection
  // when the chosen pod disappears from state.
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    if (agents.length === 0) {
      if (selectedPodId !== null) setSelectedPodId(null);
      return;
    }
    const stillThere = agents.some((a) => agentIdentity(a) === selectedPodId);
    if (!stillThere) {
      setSelectedPodId(agentIdentity(agents[0]));
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [agents, selectedPodId]);

  const selectedAgent = agents.find((a) => agentIdentity(a) === selectedPodId) ?? null;

  const onAllocate = useCallback(() => {
    dispatch({ type: "OPEN_WINDOW", appId: "settings" });
    navigate({
      kind: "settings",
      section: "agents",
      params: new URLSearchParams(),
    });
  }, [dispatch]);

  // Empty state — no agents at all. We still allow Shared to be
  // useful eventually, but the bind flow needs at least one pod
  // to provision against, so hold the existing CTA.
  if (agents.length === 0) {
    return (
      <div
        className="flex flex-col h-full"
        style={{ background: "var(--bg-window)" }}
      >
        <Header podId={null} agentType={null} activeTab={activeTab} />
        <div className="flex-1 flex items-center justify-center p-8">
          <div
            className="w-[420px] rounded-2xl p-8 flex flex-col items-center text-center"
            style={{
              background: "rgba(30,30,30,0.65)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div
              className="w-14 h-14 rounded-2xl flex items-center justify-center mb-4"
              style={{
                background: "linear-gradient(135deg, #7C4DFF, #4A148C)",
              }}
            >
              <Rocket size={28} className="text-white" />
            </div>
            <div className="text-base font-semibold text-[var(--text-primary)]">
              No pods.
            </div>
            <div className="text-xs text-[var(--text-secondary)] mt-1.5 max-w-[300px] leading-relaxed">
              Allocate a pod first — then its inbox, Downloads folder, and
              shared folders will appear here.
            </div>
            <button
              onClick={onAllocate}
              className="mt-5 w-full px-4 py-2.5 rounded-lg text-sm font-semibold text-white transition-colors"
              style={{ background: "var(--accent-primary)" }}
            >
              Allocate a pod →
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Sidebar greys out (still visible) when Shared is active. Folder-level
  // sharing targets are configured from each binding's settings.
  const sidebarDisabled = activeTab === "shared" || activeTab === "browse";

  return (
    <div
      className="flex flex-col h-full"
      style={{ background: "var(--bg-window)" }}
    >
      <Header
        podId={selectedAgent?.pod_id ?? null}
        agentType={selectedAgent?.agent_type ?? null}
        activeTab={activeTab}
      />
      <div className="flex flex-1 min-h-0">
        <Sidebar
          agents={agents}
          selectedPodId={selectedPodId}
          onSelect={setSelectedPodId}
          disabled={sidebarDisabled}
        />
        <div className="flex-1 flex flex-col min-w-0">
          <TabStrip activeTab={activeTab} onSelect={setActiveTab} />
          <div className="flex-1 overflow-hidden flex flex-col">
            {activeTab === "browse" ? (
              <FileBrowser agents={agents} client={client} />
            ) : activeTab === "shared" ? (
              <SharedTab agents={agents} included={included} client={client} />
            ) : !selectedAgent ? (
              <div className="flex-1 flex items-center justify-center text-sm text-[var(--text-secondary)]">
                Select a pod from the left.
              </div>
            ) : activeTab === "inbox" ? (
              <InboxTab agent={selectedAgent} client={client} />
            ) : (
              <DownloadsTab agent={selectedAgent} client={client} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================
// Header — small status bar above the split layout
// ============================================================

const Header: FC<{
  podId: string | null;
  agentType: string | null;
  activeTab: TabId;
}> = ({ podId, agentType, activeTab }) => {
  const isShared = activeTab === "shared";
  const isBrowse = activeTab === "browse";
  return (
    <div
      className="px-5 py-3 flex items-center gap-3 flex-shrink-0"
      style={{ borderBottom: "1px solid var(--border-subtle)" }}
    >
      {isShared ? (
        <FolderSync size={18} className="text-[var(--accent-primary)]" />
      ) : isBrowse ? (
        <Home size={18} className="text-[var(--accent-primary)]" />
      ) : (
        <Folder size={18} className="text-[var(--accent-primary)]" />
      )}
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold text-[var(--text-primary)]">
          {isBrowse
            ? "Files — Browser"
            : isShared
              ? "Files — Shared folders"
              : `Files${podId ? ` — Pod ${podId}` : ""}`}
        </div>
        <div className="text-[11px] text-[var(--text-secondary)] truncate">
          {isBrowse
            ? "Browse Tytus Home, shared folders, and pod workspaces"
            : isShared
              ? "Use each folder's settings to choose pods and agents"
              : podId
                ? `Inbox + Downloads · ${displayAgentType(agentType)}`
                : "Per-pod inbox and local Downloads folder"}
        </div>
      </div>
    </div>
  );
};

// ============================================================
// Sidebar — pod picker (agents only)
// ============================================================

const Sidebar: FC<{
  agents: Agent[];
  selectedPodId: string | null;
  onSelect: (podId: string) => void;
  disabled?: boolean;
}> = ({ agents, selectedPodId, onSelect, disabled = false }) => (
  <div
    className="w-48 shrink-0 flex flex-col"
    style={{
      background: "var(--bg-titlebar)",
      borderRight: "1px solid var(--border-subtle)",
      opacity: disabled ? 0.45 : 1,
      pointerEvents: disabled ? "none" : "auto",
    }}
    aria-disabled={disabled || undefined}
  >
    <div
      className="px-4 py-3 text-[10px] uppercase tracking-wider font-semibold"
      style={{ color: "var(--text-secondary)" }}
    >
      Pods
    </div>
    {agents.map((a) => {
      const id = agentIdentity(a);
      const active = id === selectedPodId && !disabled;
      return (
        <button
          key={a.id || a.route_id || `${a.pod_id}-${a.agent_type}`}
          onClick={() => onSelect(id)}
          disabled={disabled}
          className="flex items-center gap-2 px-4 py-2.5 text-sm transition-colors text-left"
          style={{
            background: active ? "var(--bg-selected)" : "transparent",
            color: active ? "var(--accent-primary)" : "var(--text-primary)",
            borderLeft: active
              ? "3px solid var(--accent-primary)"
              : "3px solid transparent",
          }}
        >
          <Box
            size={14}
            className={
              active
                ? "text-[var(--accent-primary)]"
                : "text-[var(--text-secondary)]"
            }
          />
          <span className="flex-1 truncate">{a.display_label?.trim() || `Pod ${a.pod_id}`}</span>
          <span
            className="text-[10px]"
            style={{
              color: active ? "var(--accent-primary)" : "var(--text-secondary)",
              opacity: 0.7,
            }}
          >
            {displayAgentType(a.agent_type)}
          </span>
        </button>
      );
    })}
    {disabled && (
      <div
        className="px-4 py-3 text-[10px] leading-relaxed"
        style={{ color: "var(--text-secondary)" }}
      >
        Shared folders are account-scoped. Use each folder's settings to choose
        pods and agents.
      </div>
    )}
  </div>
);

// ============================================================
// Tab strip — always visible, three tabs
// ============================================================

const TabStrip: FC<{
  activeTab: TabId;
  onSelect: (tab: TabId) => void;
}> = ({ activeTab, onSelect }) => {
  const tabs: { id: TabId; label: string; icon: React.ReactNode }[] = [
    { id: "browse", label: "Browse", icon: <Home size={12} /> },
    { id: "inbox", label: "Inbox", icon: <Inbox size={12} /> },
    { id: "downloads", label: "Downloads", icon: <Download size={12} /> },
    { id: "shared", label: "Shared", icon: <FolderSync size={12} /> },
  ];
  return (
    <div
      className="flex items-stretch flex-shrink-0"
      style={{
        background: "var(--bg-titlebar, rgba(255,255,255,0.02))",
        borderBottom: "1px solid var(--border-subtle)",
      }}
    >
      {tabs.map((t) => {
        const active = activeTab === t.id;
        return (
          <button
            key={t.id}
            onClick={() => onSelect(t.id)}
            className="flex items-center gap-2 px-4 py-2 text-xs font-medium transition-colors"
            style={{
              background: active ? "var(--bg-window)" : "transparent",
              color: active ? "var(--accent-primary)" : "var(--text-secondary)",
              borderRight: "1px solid var(--border-subtle)",
              borderTop: active
                ? "2px solid var(--accent-primary)"
                : "2px solid transparent",
            }}
          >
            {t.icon}
            {t.label}
          </button>
        );
      })}
    </div>
  );
};

type BrowserSource = {
  id: string;
  label: string;
  detail: string;
  source: string;
  path?: string;
  pod?: string;
  binding?: number;
  readonly?: boolean;
};

// Sprint B Phase 5.2 — minimal extension → mime guess for the
// DownloadURL host drag-out. Browsers don't strictly need a correct
// MIME (the OS file dialog falls back to the bundled extension) but
// surfacing one improves the dropped file's icon in Finder.
const guessMime = (name: string): string => {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    svg: 'image/svg+xml', heic: 'image/heic',
    pdf: 'application/pdf',
    txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
    js: 'application/javascript', ts: 'application/typescript',
    html: 'text/html', css: 'text/css',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
    zip: 'application/zip', tar: 'application/x-tar', gz: 'application/gzip',
  };
  return map[ext] ?? 'application/octet-stream';
};

const formatBytes = (size: number): string => {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
};

const parentPath = (path: string): string => {
  const clean = path.replace(/^\/+|\/+$/g, "");
  if (!clean) return "";
  const parts = clean.split("/");
  parts.pop();
  return parts.join("/");
};

const joinPath = (base: string, child: string): string => {
  const clean = base.replace(/^\/+|\/+$/g, "");
  return clean ? `${clean}/${child}` : child;
};

const MAX_BROWSER_TRANSFER_BYTES = 100 * 1024 * 1024;

const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
};

const copyName = (name: string): string => {
  const idx = name.lastIndexOf(".");
  if (idx <= 0) return `${name} copy`;
  return `${name.slice(0, idx)} copy${name.slice(idx)}`;
};

const FileBrowser: FC<{ agents: Agent[]; client: DaemonClient }> = ({
  agents,
  client,
}) => {
  const { t } = useI18n();
  const [bindings, setBindings] = useState<Binding[]>([]);
  const [sourceId, setSourceId] = useState("tytus-home");
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<FileListEntry[]>([]);
  const [rootPath, setRootPath] = useState("");
  const [rootLabel, setRootLabel] = useState("Tytus Home");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [mutationBusy, setMutationBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  // Phase 3.0 multi-select on rows. Key by `${kind}:${path}` so files
  // and folders with the same path don't collide.
  const rowSelection = useSelection<FileListEntry>({
    keyOf: (e) => `${e.kind}:${e.path}`,
  });
  // Cmd+A select all + Esc clear, scoped to active-app so a focused
  // text input still gets its own browser-native Cmd+A.
  useEffect(() => {
    const offA = registerShortcut('active-app', 'Mod+A', () => {
      rowSelection.replace(entries);
    });
    const offEsc = registerShortcut('active-app', 'Esc', () => {
      if (rowSelection.size > 0) rowSelection.clear();
      else return false;
    });
    return () => {
      offA();
      offEsc();
    };
    // entries is captured by reference inside the handler; re-register
    // when it changes so Cmd+A picks up the latest list.
  }, [entries, rowSelection]);

  useEffect(() => {
    let cancelled = false;
    const loadBindings = async () => {
      const r = await client.getSharedFolders();
      if (cancelled) return;
      if (r.ok) setBindings(r.value.bindings);
    };
    void loadBindings();
    const unsubscribe = onSharedFoldersChanged(() => void loadBindings());
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [client]);

  const sources = useMemo<BrowserSource[]>(() => {
    const base: BrowserSource[] = [
      {
        id: "tytus-home",
        label: "Tytus Home",
        detail: "~/Tytus",
        source: "tytus-home",
      },
      {
        id: "home-inbox",
        label: "Inbox",
        detail: "~/Tytus/Inbox",
        source: "tytus-home",
        path: "Inbox",
      },
      {
        id: "home-outbox",
        label: "Outbox",
        detail: "~/Tytus/Outbox",
        source: "tytus-home",
        path: "Outbox",
      },
      {
        id: "home-downloads",
        label: "Downloads",
        detail: "~/Tytus/Downloads",
        source: "tytus-home",
        path: "Downloads",
      },
      {
        id: "home-projects",
        label: "Projects",
        detail: "~/Tytus/Projects",
        source: "tytus-home",
        path: "Projects",
      },
    ];
    for (const [i, binding] of bindings.entries()) {
      base.push({
        id: `shared-${i}`,
        label: `Shared · ${binding.bucket}`,
        detail: binding.local_path,
        source: "shared",
        binding: i,
      });
    }
    for (const agent of agents) {
      const podLabel = agent.display_label?.trim() || `Pod ${agent.pod_id}`;
      base.push({
        id: `pod-${agent.id || agent.route_id || `${agent.pod_id}-${agent.agent_type}`}`,
        label: `${podLabel} workspace`,
        detail: "/app/workspace",
        source: "pod-workspace",
        pod: agent.id || agent.route_id || agent.pod_id,
        readonly: true,
      });
    }
    return base;
  }, [agents, bindings]);

  const activeSource = sources.find((s) => s.id === sourceId) ?? sources[0];

  const mutationPayload = useCallback(
    (targetPath: string) => ({
      source: activeSource?.source ?? "tytus-home",
      binding: activeSource?.binding,
      path: joinPath(activeSource?.path ?? "", targetPath),
    }),
    [activeSource],
  );

  const refresh = useCallback(() => setRefreshNonce((n) => n + 1), []);

  useEffect(() => {
    if (!activeSource) return;
    let cancelled = false;
    const effectivePath = joinPath(activeSource.path ?? "", path);
    const load = async () => {
      setLoading(true);
      setErr(null);
      const r = await client.getFilesList({
        source: activeSource.source,
        path: effectivePath,
        pod: activeSource.pod,
        binding: activeSource.binding,
      });
      if (cancelled) return;
      setLoading(false);
      if (!r.ok) {
        setErr(r.error.message);
        setEntries([]);
        return;
      }
      setRootLabel(r.value.root_label);
      setRootPath(r.value.root_path);
      const prefix = activeSource.path ?? "";
      const visible = prefix
        ? r.value.entries.map((entry) => ({
            ...entry,
            path: entry.path.startsWith(`${prefix}/`)
              ? entry.path.slice(prefix.length + 1)
              : entry.path,
          }))
        : r.value.entries;
      setEntries(visible);
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [activeSource, client, path, refreshNonce]);

  const selectSource = (id: string) => {
    setSourceId(id);
    setPath("");
    setQuery("");
  };

  const createFolder = async () => {
    if (!activeSource || activeSource.readonly) return;
    const name = window.prompt("New folder name");
    if (!name?.trim()) return;
    setMutationBusy(true);
    setErr(null);
    const r = await client.postFilesMkdir({
      ...mutationPayload(path),
      name: name.trim(),
    });
    setMutationBusy(false);
    if (!r.ok) {
      setErr(r.error.message);
      return;
    }
    refresh();
  };

  const renameEntry = async (entry: FileListEntry) => {
    if (!activeSource || activeSource.readonly) return;
    const nextName = window.prompt("Rename to", entry.name);
    if (!nextName?.trim() || nextName.trim() === entry.name) return;
    setMutationBusy(true);
    setErr(null);
    const r = await client.postFilesRename({
      ...mutationPayload(entry.path),
      new_name: nextName.trim(),
    });
    setMutationBusy(false);
    if (!r.ok) {
      setErr(r.error.message);
      return;
    }
    refresh();
  };

  const deleteEntry = async (entry: FileListEntry) => {
    if (!activeSource || activeSource.readonly) return;
    const ok = window.confirm(
      `Move ${entry.kind === "dir" ? "folder" : "file"} "${entry.name}" to Tytus Trash?`,
    );
    if (!ok) return;
    setMutationBusy(true);
    setErr(null);
    const r = await client.postFilesTrash(mutationPayload(entry.path));
    setMutationBusy(false);
    if (!r.ok) {
      setErr(r.error.message);
      return;
    }
    refresh();
  };

  const downloadEntry = (entry: FileListEntry) => {
    if (entry.kind !== "file") return;
    const a = document.createElement("a");
    a.href = client.filesDownloadUrl(mutationPayload(entry.path));
    a.download = entry.name;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const copyOrMoveEntry = async (entry: FileListEntry, op: "copy" | "move") => {
    if (!activeSource || activeSource.readonly || entry.kind !== "file") return;
    const destination_path = window.prompt(
      `${op === "copy" ? "Copy" : "Move"} into folder path (relative to ${rootLabel})`,
      path,
    );
    if (destination_path === null) return;
    const defaultName = op === "copy" ? copyName(entry.name) : entry.name;
    const new_name = window.prompt(
      `${op === "copy" ? "Copy" : "Move"} as`,
      defaultName,
    );
    if (!new_name?.trim()) return;
    setMutationBusy(true);
    setErr(null);
    const payload = {
      ...mutationPayload(entry.path),
      destination_path: joinPath(activeSource.path ?? "", destination_path.trim()),
      new_name: new_name.trim(),
    };
    const r =
      op === "copy"
        ? await client.postFilesCopy(payload)
        : await client.postFilesMove(payload);
    setMutationBusy(false);
    if (!r.ok) {
      setErr(r.error.message);
      return;
    }
    refresh();
  };

  const uploadFiles = async (fileList: FileList | null) => {
    if (!activeSource || activeSource.readonly || !fileList?.length) return;
    setUploading(true);
    setErr(null);
    try {
      for (const file of Array.from(fileList)) {
        if (file.size > MAX_BROWSER_TRANSFER_BYTES) {
          setErr(`${file.name} exceeds the 100 MiB transfer cap.`);
          break;
        }
        const content_base64 = arrayBufferToBase64(await file.arrayBuffer());
        const r = await client.postFilesUpload({
          ...mutationPayload(path),
          name: file.name,
          content_base64,
        });
        if (!r.ok) {
          setErr(`${file.name}: ${r.error.message}`);
          break;
        }
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Upload failed");
    } finally {
      if (uploadInputRef.current) uploadInputRef.current.value = "";
      setUploading(false);
      setDragActive(false);
      refresh();
    }
  };

  const filtered = entries.filter((entry) =>
    entry.name.toLowerCase().includes(query.toLowerCase()),
  );

  const crumbs = path ? path.split("/").filter(Boolean) : [];

  return (
    <div className="flex flex-1 min-h-0">
      <div
        className="w-60 shrink-0 overflow-y-auto custom-scrollbar"
        style={{
          background: "var(--bg-sidebar, rgba(255,255,255,0.02))",
          borderRight: "1px solid var(--border-subtle)",
        }}
      >
        <div className="px-4 py-3 text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
          {t('files.sources')}
        </div>
        {sources.map((source) => {
          const active = source.id === sourceId;
          return (
            <button
              key={source.id}
              onClick={() => selectSource(source.id)}
              className="w-full px-4 py-2.5 flex items-center gap-2 text-left transition-colors"
              style={{
                background: active ? "rgba(124,77,255,0.16)" : "transparent",
                color: active ? "var(--accent-primary)" : "var(--text-primary)",
              }}
            >
              {source.source === "pod-workspace" ? (
                <Box size={15} />
              ) : source.source === "shared" ? (
                <FolderSync size={15} />
              ) : (
                <Folder size={15} />
              )}
              <span className="min-w-0">
                <span className="block text-xs font-medium truncate">
                  {source.label}
                </span>
                <span className="block text-[10px] text-[var(--text-secondary)] truncate">
                  {source.detail}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex-1 flex flex-col min-w-0">
        <div
          className="px-4 py-2.5 flex items-center gap-3 border-b"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <button
            onClick={() => setPath(parentPath(path))}
            disabled={!path}
            className="p-1.5 rounded-md disabled:opacity-40"
            style={{
              background: "var(--bg-hover, rgba(255,255,255,0.04))",
              color: "var(--text-primary)",
            }}
            title={t('files.up')}
          >
            <ArrowUp size={14} />
          </button>
          <button
            onClick={refresh}
            disabled={loading}
            className="p-1.5 rounded-md disabled:opacity-40"
            style={{
              background: "var(--bg-hover, rgba(255,255,255,0.04))",
              color: "var(--text-primary)",
            }}
            title={t('common.refresh')}
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </button>
          {!activeSource?.readonly && (
            <button
              onClick={createFolder}
              disabled={mutationBusy || uploading}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs disabled:opacity-50"
              style={{
                background: "var(--accent-primary)",
                color: "white",
              }}
            >
              {mutationBusy ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Plus size={13} />
              )}
              New folder
            </button>
          )}
          {!activeSource?.readonly && (
            <>
              <input
                ref={uploadInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => void uploadFiles(e.currentTarget.files)}
              />
              <button
                onClick={() => uploadInputRef.current?.click()}
                disabled={mutationBusy || uploading}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs disabled:opacity-50"
                style={{
                  background: "var(--bg-hover, rgba(255,255,255,0.04))",
                  color: "var(--text-primary)",
                  border: "1px solid var(--border-default)",
                }}
              >
                {uploading ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Upload size={13} />
                )}
                Upload
              </button>
            </>
          )}
          <div className="flex-1 min-w-0 flex items-center gap-1 text-xs text-[var(--text-secondary)] truncate">
            <span className="font-semibold text-[var(--text-primary)]">
              {rootLabel}
            </span>
            {crumbs.map((crumb, i) => (
              <span
                key={`${i}-${crumb}`}
                className="flex items-center gap-1 min-w-0"
              >
                <ChevronRight size={12} />
                <button
                  className="hover:text-[var(--text-primary)] truncate"
                  onClick={() => setPath(crumbs.slice(0, i + 1).join("/"))}
                >
                  {crumb}
                </button>
              </span>
            ))}
          </div>
          <div
            className="w-56 flex items-center gap-2 px-2 py-1.5 rounded-md"
            style={{
              background: "rgba(0,0,0,0.20)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <Search size={13} className="text-[var(--text-secondary)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('files.searchPlaceholder')}
              className="w-full bg-transparent outline-none text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
            />
          </div>
        </div>

        {err && (
          <div
            className="m-4 p-3 rounded-md text-xs flex items-start gap-2"
            style={{
              background: "rgba(244,67,54,0.10)",
              border: "1px solid rgba(244,67,54,0.30)",
              color: "#FFCDD2",
            }}
          >
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            {err}
          </div>
        )}

        <div
          className="relative flex-1 overflow-y-auto custom-scrollbar p-3"
          onDragEnter={(e) => {
            if (activeSource?.readonly) return;
            e.preventDefault();
            setDragActive(true);
          }}
          onDragOver={(e) => {
            if (activeSource?.readonly) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setDragActive(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setDragActive(false);
          }}
          onDrop={(e) => {
            if (activeSource?.readonly) return;
            e.preventDefault();
            void uploadFiles(e.dataTransfer.files);
          }}
        >
          {dragActive && !activeSource?.readonly && (
            <div
              className="absolute inset-3 z-10 rounded-lg flex flex-col items-center justify-center pointer-events-none"
              style={{
                background: "rgba(124,77,255,0.16)",
                border: "1px dashed var(--accent-primary)",
                color: "var(--text-primary)",
                backdropFilter: "blur(3px)",
              }}
            >
              <Upload size={26} className="mb-2 text-[var(--accent-primary)]" />
              <div className="text-sm font-semibold">{t('files.dropToUpload')}</div>
              <div className="text-[11px] text-[var(--text-secondary)] mt-1">
                {t('files.uploadLimitHint')}
              </div>
            </div>
          )}
          {loading ? (
            <div className="h-full flex items-center justify-center text-sm text-[var(--text-secondary)] gap-2">
              <Loader2 size={16} className="animate-spin" /> {t('files.loadingFolder')}
            </div>
          ) : filtered.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center text-[var(--text-secondary)]">
              <FolderOpen
                size={28}
                className="mb-2 text-[var(--accent-primary)]"
              />
              <div className="text-sm">{t('files.emptyFolder')}</div>
              <div className="text-[11px] mt-1 max-w-[360px]">
                {activeSource?.readonly
                  ? "This pod workspace is read-only from Files for now. Use Terminal for writes."
                  : "Use Upload or New folder to add content here."}
              </div>
            </div>
          ) : (
            <div className="rounded-lg overflow-hidden border border-[var(--border-subtle)]">
              <div
                className="grid grid-cols-[1fr_96px_130px_188px] gap-3 px-3 py-2 text-[11px] uppercase tracking-wider text-[var(--text-secondary)]"
                style={{ background: "rgba(255,255,255,0.03)" }}
              >
                <span>{t('files.table.name')}</span>
                <span>{t('files.table.size')}</span>
                <span>{t('files.table.modified')}</span>
                <span>{t('files.table.actions')}</span>
              </div>
              {filtered.map((entry) => {
                const isSelected = rowSelection.isSelected(entry);
                const entryFullPath = joinPath(activeSource?.path ?? "", joinPath(path, entry.name));
                const entryRef: FileRef = refFromDaemonPath(entryFullPath, {
                  daemonSource: activeSource?.source ?? "tytus-home",
                  binding: activeSource?.binding,
                  pod: activeSource?.pod,
                  readonly: entry.readonly,
                });
                return (
                <div
                  key={`${entry.kind}:${entry.path}`}
                  draggable
                  onDragStart={(e) => {
                    // If the row being dragged is part of an existing
                    // multi-selection, drag the whole selection. Else
                    // drag just this row (and select it visually).
                    const refs: FileRef[] = isSelected
                      ? rowSelection.selectedItems(filtered).map((s) => {
                          const fp = joinPath(activeSource?.path ?? "", joinPath(path, s.name));
                          return refFromDaemonPath(fp, {
                            daemonSource: activeSource?.source ?? "tytus-home",
                            binding: activeSource?.binding,
                            pod: activeSource?.pod,
                            readonly: s.readonly,
                          });
                        })
                      : [entryRef];
                    serializePayload(e.dataTransfer, { kind: 'file', refs });
                    // Sprint B Phase 5.2 — host drag-out via DownloadURL.
                    // Single-file drags only (Chromium's DownloadURL takes
                    // one mime:filename:url triple). Daemon-backed files
                    // expose a stable HTTP URL; we don't synthesise blob
                    // URLs here, which keeps the dragstart synchronous.
                    // The browser kicks off the download when the user
                    // releases over the host filesystem (Finder, etc.).
                    if (refs.length === 1 && entry.kind === 'file') {
                      try {
                        const downloadUrl = client.filesDownloadUrl(
                          mutationPayload(entryFullPath),
                        );
                        const mime = guessMime(entry.name);
                        e.dataTransfer.setData(
                          'DownloadURL',
                          `${mime}:${entry.name}:${downloadUrl}`,
                        );
                      } catch {
                        /* daemon download URL unavailable — drag-out skipped */
                      }
                    }
                    try {
                      e.dataTransfer.effectAllowed = 'copyMove';
                    } catch {
                      /* Some browser drag backends reject effectAllowed. */
                    }
                    if (!isSelected) rowSelection.selectOne(entry);
                  }}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey) {
                      rowSelection.toggle(entry);
                    } else if (e.shiftKey) {
                      rowSelection.rangeFrom(entry, filtered);
                    } else {
                      rowSelection.selectOne(entry);
                    }
                  }}
                  onDoubleClick={() => {
                    if (entry.kind === "dir")
                      setPath(joinPath(path, entry.name));
                  }}
                  className="w-full grid grid-cols-[1fr_96px_130px_188px] gap-3 px-3 py-2 text-left text-xs border-t border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
                  style={{
                    background: isSelected
                      ? 'rgba(124,77,255,0.18)'
                      : undefined,
                    cursor: 'grab',
                  }}
                >
                  <span className="flex items-center gap-2 min-w-0 text-[var(--text-primary)]">
                    {entry.kind === "dir" ? (
                      <Folder size={14} />
                    ) : (
                      <FileText size={14} />
                    )}
                    <span className="truncate">{entry.name}</span>
                    {entry.readonly && (
                      <span className="text-[10px] text-[var(--text-secondary)]">
                        read-only
                      </span>
                    )}
                  </span>
                  <span className="text-[var(--text-secondary)] font-mono">
                    {entry.kind === "dir" ? "—" : formatBytes(entry.size)}
                  </span>
                  <span className="text-[var(--text-secondary)] truncate">
                    {entry.modified_at
                      ? new Date(entry.modified_at * 1000).toLocaleDateString()
                      : "—"}
                  </span>
                  <span className="flex items-center gap-1">
                    {activeSource?.readonly ? (
                      <span className="text-[10px] text-[var(--text-secondary)]">
                        —
                      </span>
                    ) : (
                      <>
                        <button
                          onClick={() => downloadEntry(entry)}
                          disabled={mutationBusy || uploading || entry.kind !== "file"}
                          className="p-1 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          title={t('common.download')}
                        >
                          <Download size={12} />
                        </button>
                        <button
                          onClick={() => void copyOrMoveEntry(entry, "copy")}
                          disabled={mutationBusy || uploading || entry.kind !== "file"}
                          className="p-1 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          title={t('common.copy')}
                        >
                          <CopyIcon size={12} />
                        </button>
                        <button
                          onClick={() => void copyOrMoveEntry(entry, "move")}
                          disabled={mutationBusy || uploading || entry.kind !== "file"}
                          className="p-1 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          title={t('common.move')}
                        >
                          <MoveRight size={12} />
                        </button>
                        <button
                          onClick={() => void renameEntry(entry)}
                          disabled={mutationBusy || uploading}
                          className="p-1 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          title={t('common.rename')}
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          onClick={() => void deleteEntry(entry)}
                          disabled={mutationBusy || uploading}
                          className="p-1 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          title={t('common.delete')}
                        >
                          <Trash2 size={12} />
                        </button>
                      </>
                    )}
                  </span>
                </div>
                );
              })}
            </div>
          )}
        </div>

        <div
          className="px-4 py-2 text-[11px] text-[var(--text-secondary)] flex items-center justify-between border-t"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <span>
            {filtered.length} item{filtered.length === 1 ? "" : "s"} ·{" "}
            {rootPath}
            {path ? `/${path}` : ""}
          </span>
          <span>
            {activeSource?.readonly
              ? "Read-only pod source"
              : "Safe root-anchored source"}
          </span>
        </div>
      </div>
    </div>
  );
};

// ============================================================
// InboxTab — auto-fires ls-inbox on mount + on pod switch
// ============================================================

/**
 * Phase 7 cont — open-with hooks for Image / Document / Archive.
 *
 * Inbox rows arrive as raw `ls` output ("photo.png 245K Apr 28 14:22" or
 * just "photo.png"); we take the first whitespace-separated token as
 * the file name. Returns null when the extension has no association in
 * FILE_ASSOCIATIONS (then no menu opens), or when the matched app is
 * not Image / Document / Archive (TextEditor, CodeEditor, … each have
 * their own pre-existing default-open path elsewhere).
 */
const InboxTab: FC<{ agent: Agent; client: DaemonClient }> = ({
  agent,
  client,
}) => {
  const { dispatch } = useOS();
  const [job, setJob] = useState<{ id: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState<string | null>(null);

  const podSelector = agent.id || agent.route_id || agent.pod_id;

  const onFileContext = useCallback(
    (e: React.MouseEvent, line: string) => {
      const filename = inboxLineToFilename(line);
      if (!filename) return;
      const items = buildFileOpenWithMenu(filename);
      if (!items) return;
      e.preventDefault();
      e.stopPropagation();
      dispatch({
        type: "SHOW_CONTEXT_MENU",
        x: e.clientX,
        y: e.clientY,
        menuType: "file",
        items,
        contextData: { file: filename, podId: podSelector },
      });
    },
    [dispatch, podSelector],
  );

  const onRefresh = useCallback(async () => {
    setSubmitting(true);
    setSubmitErr(null);
    setJob(null);
    const r = await client.postPodRunStreamed(podSelector, "ls-inbox");
    setSubmitting(false);
    if (!r.ok) {
      setSubmitErr(r.error.message);
      return;
    }
    setJob({ id: r.value.job_id });
  }, [client, podSelector]);

  // Auto-fire on tab mount + when pod changes. Reset job state so
  // a stale stream from the previous pod doesn't leak through.
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setSubmitting(true);
      setSubmitErr(null);
      setJob(null);
      const r = await client.postPodRunStreamed(podSelector, "ls-inbox");
      if (cancelled) return;
      setSubmitting(false);
      if (!r.ok) {
        setSubmitErr(r.error.message);
        return;
      }
      setJob({ id: r.value.job_id });
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [client, podSelector]);

  const streamUrl = job ? client.jobStreamUrl(job.id) : null;
  const stream = useJobStream({ url: streamUrl });
  const done =
    stream.status === "success" ||
    stream.status === "failed" ||
    stream.status === "lost";
  const inFlight = submitting || (job !== null && !done);

  // After exit, if we never received usable file rows, treat as empty inbox.
  // Older pods can print raw stderr like "No such file or directory" when
  // /app/workspace/inbox has not been created yet. That is a friendly empty
  // state, not a red failure banner.
  const rawLines = stream.lines.filter((l) => l.trim().length > 0);
  const missingInbox = done && rawLines.some(isMissingInboxDiagnostic);
  const lines = missingInbox ? [] : rawLines;
  const isEmptyResult =
    done && stream.status !== "lost" && (lines.length === 0 || missingInbox);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div
        className="px-5 py-3 flex items-center gap-3 flex-shrink-0"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        <div className="flex-1 min-w-0">
          <div className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
            <Folder size={14} className="text-[var(--accent-primary)]" />
            inbox/
          </div>
          <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
            <code className="font-mono">/app/workspace/inbox/</code> on pod{" "}
            {agent.pod_id}
          </div>
        </div>
        <button
          onClick={onRefresh}
          disabled={inFlight}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] transition-colors disabled:opacity-60"
          style={{
            background: "var(--bg-hover, rgba(255,255,255,0.04))",
            border: "1px solid var(--border-default)",
            color: "var(--text-secondary)",
          }}
        >
          {inFlight ? (
            <Loader2 size={11} className="animate-spin" />
          ) : (
            <RefreshCw size={11} />
          )}
          Refresh inbox
        </button>
      </div>

      {submitErr && (
        <div
          className="m-4 p-3 rounded-md text-xs flex items-start gap-2"
          style={{
            background: "rgba(244,67,54,0.10)",
            border: "1px solid rgba(244,67,54,0.30)",
            color: "#FFCDD2",
          }}
        >
          <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
          <span>Couldn't list inbox: {submitErr}</span>
        </div>
      )}

      <div className="flex-1 overflow-y-auto custom-scrollbar p-4">
        {!job && submitting && (
          <div className="h-full flex flex-col items-center justify-center text-center text-[var(--text-secondary)]">
            <Loader2
              size={20}
              className="animate-spin mb-2 text-[var(--accent-primary)]"
            />
            <div className="text-xs">Listing inbox…</div>
          </div>
        )}

        {isEmptyResult && (
          <div className="h-full flex flex-col items-center justify-center text-center text-[var(--text-secondary)]">
            <div
              className="w-14 h-14 rounded-full flex items-center justify-center mb-3"
              style={{
                background: "rgba(124,77,255,0.10)",
                border: "1px solid rgba(124,77,255,0.25)",
              }}
            >
              <Inbox size={22} className="text-[var(--accent-primary)]" />
            </div>
            <div className="text-sm">
              {missingInbox ? "Inbox is not created yet." : "Inbox is empty."}
            </div>
            <div className="text-[11px] mt-1 max-w-[380px] leading-relaxed">
              {missingInbox
                ? "This pod has not received any inbox files yet. Tytus will create the folder automatically on the first drop/upload, and new pods create it during bootstrap."
                : "Files dropped to /app/workspace/inbox/ on this pod appear here."}
            </div>
          </div>
        )}

        {job && lines.length > 0 && (
          <div
            className="rounded-md overflow-hidden"
            style={{
              background: "#0A0A0A",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div
              className="px-3 py-2 flex items-center justify-between text-[11px]"
              style={{
                background: "rgba(255,255,255,0.02)",
                borderBottom: "1px solid var(--border-subtle)",
              }}
            >
              <span className="text-[var(--text-secondary)]">
                ls-inbox · {lines.length} entr
                {lines.length === 1 ? "y" : "ies"} ·{" "}
                <span
                  style={{
                    color:
                      stream.status === "success"
                        ? "#A5D6A7"
                        : stream.status === "failed"
                          ? "#FF8A80"
                          : stream.status === "lost"
                            ? "#FFB74D"
                            : "#9E9E9E",
                  }}
                >
                  {stream.status}
                  {stream.exitCode !== null && ` (exit ${stream.exitCode})`}
                </span>
              </span>
            </div>
            <ul
              className="font-mono text-[12px] leading-relaxed p-3 m-0"
              style={{
                color: "#E0E0E0",
                maxHeight: "100%",
                overflowY: "auto",
                listStyle: "none",
              }}
            >
              {lines.map((line, i) => (
                <li
                  key={`${i}-${line}`}
                  className="flex items-center gap-2 py-0.5 cursor-default"
                  onContextMenu={(e) => onFileContext(e, line)}
                  title="Right-click for Open with…"
                >
                  <FileText
                    size={12}
                    className="text-[var(--text-secondary)] shrink-0"
                  />
                  <span className="truncate">{line}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {stream.status === "failed" && job && !missingInbox && (
          <div
            className="mt-3 p-3 rounded-md text-xs flex items-start gap-2"
            style={{
              background: "rgba(244,67,54,0.10)",
              border: "1px solid rgba(244,67,54,0.30)",
              color: "#FFCDD2",
            }}
          >
            <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
            <span>
              ls-inbox exited non-zero
              {stream.exitCode !== null && ` (code ${stream.exitCode})`}. The
              inbox directory may not exist on this pod yet.
            </span>
          </div>
        )}

        {stream.status === "lost" && job && (
          <div
            className="mt-3 p-3 rounded-md text-xs flex items-start gap-2"
            style={{
              background: "rgba(255,193,7,0.10)",
              border: "1px solid rgba(255,193,7,0.30)",
              color: "#FFE082",
            }}
          >
            <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
            <span>
              Lost connection to job stream. Click Refresh inbox to retry.
            </span>
          </div>
        )}
      </div>
    </div>
  );
};

// ============================================================
// DownloadsTab — single CTA opens local Downloads folder
// ============================================================

const DownloadsTab: FC<{ agent: Agent; client: DaemonClient }> = ({
  agent,
  client,
}) => {
  const [opening, setOpening] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [openedTick, setOpenedTick] = useState(0);

  // Path display mirrors daemon convention: ~/Tytus/Downloads/pod-NN/
  const localPath = useMemo(
    () => `~/Tytus/Downloads/pod-${agent.pod_id}/`,
    [agent.pod_id],
  );

  const podSelector = agent.id || agent.route_id || agent.pod_id;

  const onOpen = useCallback(async () => {
    setOpening(true);
    setErr(null);
    const r = await client.postFilesOpenDownloads(podSelector);
    setOpening(false);
    if (!r.ok) {
      setErr(r.error.message);
      return;
    }
    setOpenedTick((t) => t + 1);
  }, [client, podSelector]);

  // Ephemeral "opened" toast — clear after 3s of the latest tick.
  const [openedVisible, setOpenedVisible] = useState(false);
  useEffect(() => {
    if (openedTick === 0) return;
    /* eslint-disable-next-line react-hooks/set-state-in-effect */
    setOpenedVisible(true);
    const t = setTimeout(() => setOpenedVisible(false), 3000);
    return () => clearTimeout(t);
  }, [openedTick]);

  return (
    <div className="flex-1 flex flex-col min-h-0 p-6">
      <div className="flex items-start gap-4">
        <div
          className="w-12 h-12 rounded-xl flex items-center justify-center flex-shrink-0"
          style={{
            background: "rgba(124,77,255,0.10)",
            border: "1px solid rgba(124,77,255,0.25)",
          }}
        >
          <Download size={22} className="text-[var(--accent-primary)]" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-semibold text-[var(--text-primary)]">
            Downloads for pod {agent.pod_id}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)] mt-1 leading-relaxed">
            Files pulled from this pod land in Tytus Home, scoped per pod.
            Legacy files in ~/Downloads/tytus stay untouched.
          </div>
          <div
            className="mt-3 inline-block font-mono text-[11px] px-2.5 py-1.5 rounded-sm"
            style={{
              background: "rgba(255,255,255,0.04)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {localPath}
          </div>
        </div>
      </div>

      <div className="mt-5 flex items-center gap-3">
        <button
          onClick={onOpen}
          disabled={opening}
          className="flex items-center gap-1.5 px-4 py-2 rounded-md text-sm font-semibold text-white transition-colors disabled:opacity-60"
          style={{ background: "var(--accent-primary)" }}
        >
          {opening ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <ExternalLink size={14} />
          )}
          Open Downloads folder for pod {agent.pod_id}
        </button>
        {openedVisible && (
          <span className="text-[11px]" style={{ color: "#A5D6A7" }}>
            Opened in Finder.
          </span>
        )}
      </div>

      {err && (
        <div
          className="mt-4 p-3 rounded-md text-xs flex items-start gap-2"
          style={{
            background: "rgba(244,67,54,0.10)",
            border: "1px solid rgba(244,67,54,0.30)",
            color: "#FFCDD2",
          }}
        >
          <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
          <span>Couldn't open Downloads folder: {err}</span>
        </div>
      )}
    </div>
  );
};

// ============================================================
// SharedTab — account-scoped bindings (manifest §7.5)
// ============================================================

// Bucket name: 3–63 chars, lowercase alnum + dot + hyphen, starts/ends
// alnum. Mirrors S3/Garage spec which is what the daemon enforces.
const BUCKET_RE = /^[a-z0-9]([a-z0-9.-]{1,61}[a-z0-9])?$/;

const validateBucket = (s: string): string | null => {
  if (s.length < 3) return "Bucket name must be at least 3 characters.";
  if (s.length > 63) return "Bucket name must be 63 characters or fewer.";
  if (!BUCKET_RE.test(s)) {
    return "Use lowercase letters, digits, dot, hyphen. Must start and end with a letter or digit.";
  }
  return null;
};

const bucketNameFromLocalPath = (path: string): string => {
  const leaf =
    path
      .trim()
      .replace(/\\/g, "/")
      .replace(/\/+$/, "")
      .split("/")
      .filter(Boolean)
      .pop() ?? "shared";
  const slug = leaf
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/[.-]{2,}/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 63);

  if (slug.length >= 3) return slug;
  if (slug.length > 0) return `${slug}-folder`.slice(0, 63);
  return "shared";
};

const sharedBindingKey = (binding: Pick<Binding, "bucket" | "local_path">): string =>
  `${binding.bucket}\u0000${binding.local_path}`;

const SharedTab: FC<{
  agents: Agent[];
  included: IncludedPod[];
  client: DaemonClient;
}> = ({
  agents,
  included,
  client,
}) => {
  const { t } = useI18n();
  const { addNotification } = useNotifications();
  const [bindings, setBindings] = useState<Binding[] | null>(null);
  const [sharingDefaults, setSharingDefaults] =
    useState<SharingDefaults | null>(null);
  const [garageStatus, setGarageStatus] = useState<GaragetytusStatus | null>(
    null,
  );
  const [listErr, setListErr] = useState<string | null>(null);
  const [listing, setListing] = useState(false);

  const [bindModalOpen, setBindModalOpen] = useState(false);
  const [settingsBinding, setSettingsBinding] = useState<Binding | null>(null);
  const shareTargets = useMemo(
    () => buildShareTargets(agents, included),
    [agents, included],
  );

  // Sync-now job (single-flight with bind-stream — only one
  // shared-folders job at a time per the task spec).
  const [syncJob, setSyncJob] = useState<{ id: string } | null>(null);
  const [syncBindingKey, setSyncBindingKey] = useState<string | null>(null);
  const [syncErr, setSyncErr] = useState<string | null>(null);
  const [syncSubmitting, setSyncSubmitting] = useState(false);
  const syncStreamUrl = syncJob ? client.jobStreamUrl(syncJob.id) : null;
  const syncStream = useJobStream({ url: syncStreamUrl });
  const syncDone =
    syncStream.status === "success" ||
    syncStream.status === "failed" ||
    syncStream.status === "lost";
  const syncInFlight = syncSubmitting || (syncJob !== null && !syncDone);
  const sharingPaused = sharingDefaults?.sharing_globally_enabled === false;
  const garageWarning =
    garageStatus?.garage_endpoint_reachable === false
      ? (garageStatus.warnings[0] ??
        `Tytus tunnel is not reaching Garage at ${garageStatus.garage_endpoint ?? "10.42.42.1:3900"}.`)
      : null;
  const sharingBlocked = syncInFlight || sharingPaused || garageWarning !== null;

  // Per-binding "open" inline error (e.g. orphaned local path).
  const [openErrByPath, setOpenErrByPath] = useState<Record<string, string>>(
    {},
  );
  const [openCacheErr, setOpenCacheErr] = useState<string | null>(null);
  const [tunnelConnecting, setTunnelConnecting] = useState(false);
  const [tunnelConnectErr, setTunnelConnectErr] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<Binding[] | null> => {
    setListing(true);
    setListErr(null);
    const [r, defaults, garage] = await Promise.all([
      client.getSharedFolders(),
      client.getSharingDefaults(),
      client.getGaragetytusStatus(),
    ]);
    setListing(false);
    if (garage.ok) setGarageStatus(garage.value);
    if (!r.ok) {
      setListErr(r.error.message);
      return null;
    }
    setBindings(r.value.bindings);
    if (defaults.ok) {
      setSharingDefaults(defaults.value);
    } else {
      setListErr(defaults.error.message);
    }
    return r.value.bindings;
  }, [client]);

  // Auto-fire on tab mount.
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setListing(true);
      setListErr(null);
      const [r, defaults, garage] = await Promise.all([
        client.getSharedFolders(),
        client.getSharingDefaults(),
        client.getGaragetytusStatus(),
      ]);
      if (cancelled) return;
      setListing(false);
      if (garage.ok) setGarageStatus(garage.value);
      if (!r.ok) {
        setListErr(r.error.message);
        return;
      }
      setBindings(r.value.bindings);
      if (defaults.ok) {
        setSharingDefaults(defaults.value);
      } else {
        setListErr(defaults.error.message);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [client]);

  // When sync-now finishes successfully, refresh the bindings.
  // The setState-in-effect lint warning is suppressed: refresh()
  // calls setState internally, but we're reacting to a one-shot
  // stream-state transition, not derived render state.
  const lastHandledSyncStatusRef = useRef<string | null>(null);
  useEffect(() => {
    if (!syncJob) return;
    if (lastHandledSyncStatusRef.current === syncStream.status) return;
    if (syncDone) {
      lastHandledSyncStatusRef.current = syncStream.status;
      if (syncStream.status === "success") {
        /* eslint-disable-next-line react-hooks/set-state-in-effect */
        void refresh();
        window.setTimeout(() => void refresh(), 1500);
      }
    }
  }, [syncJob, syncStream.status, syncDone, refresh]);

  const onSyncNow = useCallback(async () => {
    if (sharingBlocked) return;
    setSyncSubmitting(true);
    setSyncErr(null);
    setSyncJob(null);
    setSyncBindingKey(null);
    lastHandledSyncStatusRef.current = null;
    const r = await client.postSharedFoldersRunStreamed("refresh-all");
    setSyncSubmitting(false);
    if (!r.ok) {
      setSyncErr(r.error.message);
      return;
    }
    setSyncJob({ id: r.value.job_id });
  }, [client, sharingBlocked]);

  const onSyncBindingNow = useCallback(
    async (binding: Binding) => {
      if (sharingBlocked || binding.sync_status?.active) return;
      const key = sharedBindingKey(binding);
      setSyncSubmitting(true);
      setSyncErr(null);
      setSyncJob(null);
      setSyncBindingKey(key);
      lastHandledSyncStatusRef.current = null;
      const r = await client.postSharedFoldersSyncNow({
        bucket: binding.bucket,
        local_path: binding.local_path,
      });
      setSyncSubmitting(false);
      if (!r.ok) {
        setSyncErr(r.error.message);
        void refresh();
        return;
      }
      setSyncJob({ id: r.value.job_id });
      void refresh();
    },
    [client, refresh, sharingBlocked],
  );

  const onConnectTunnel = useCallback(async () => {
    if (tunnelConnecting) return;
    setTunnelConnecting(true);
    setTunnelConnectErr(null);
    const r = await client.postConnect();
    setTunnelConnecting(false);
    if (!r.ok) {
      setTunnelConnectErr(r.error.message);
      return;
    }
    // Native connect can open Terminal/Touch ID. Poll after approval so the
    // Shared tab warning clears without making users hunt for Refresh.
    window.setTimeout(() => void refresh(), 1500);
    window.setTimeout(() => void refresh(), 5000);
  }, [client, refresh, tunnelConnecting]);

  const onOpenCache = useCallback(async () => {
    setOpenCacheErr(null);
    const r = await client.postSharedFoldersOpenCache();
    if (!r.ok) {
      setOpenCacheErr(r.error.message);
    }
  }, [client]);

  const onOpenBinding = useCallback(
    async (b: Binding) => {
      setOpenErrByPath((prev) => {
        const next = { ...prev };
        delete next[b.local_path];
        return next;
      });
      const r = await client.postSharedFoldersOpen(b.local_path);
      if (!r.ok) {
        const msg =
          r.error.code === "not_found" || r.error.status === 404
            ? "Local folder is missing — it may have been moved or deleted."
            : r.error.message;
        setOpenErrByPath((prev) => ({ ...prev, [b.local_path]: msg }));
      }
    },
    [client],
  );

  const onRemoveBinding = useCallback(
    async (b: Binding) => {
      if (sharingBlocked) return;
      const ok = window.confirm(
        `Remove "${b.bucket}" from shared folders?\n\nThis only removes the Tytus sharing binding. It does not delete files from your Mac.`,
      );
      if (!ok) return;
      setOpenErrByPath((prev) => {
        const next = { ...prev };
        delete next[b.local_path];
        return next;
      });
      const r = await client.postSharedFoldersRemove({
        bucket: b.bucket,
        local_path: b.local_path,
      });
      if (!r.ok) {
        setOpenErrByPath((prev) => ({
          ...prev,
          [b.local_path]: r.error.message,
        }));
        return;
      }
      if (settingsBinding?.bucket === b.bucket && settingsBinding.local_path === b.local_path) {
        setSettingsBinding(null);
      }
      await refresh();
      emitSharedFoldersChanged();
      addNotification({
        appId: "filemanager",
        appName: "Files",
        appIcon: "FolderSync",
        title: "Shared folder removed",
        message: "The folder was removed from sharing. Local files were not deleted.",
        isRead: false,
      });
    },
    [addNotification, client, refresh, settingsBinding, sharingBlocked],
  );

  const onBindSuccess = useCallback(async () => {
    setBindModalOpen(false);
    await refresh();
    emitSharedFoldersChanged();
    addNotification({
      appId: "filemanager",
      appName: "Files",
      appIcon: "FolderSync",
      title: t("files.shared.boundNotificationTitle"),
      message: t("files.shared.boundNotificationMessage"),
      isRead: false,
    });
  }, [addNotification, refresh, t]);

  const onSettingsSuccess = useCallback(async () => {
    const nextBindings = await refresh();
    emitSharedFoldersChanged();
    const current = settingsBinding;
    if (current && nextBindings) {
      const updated = nextBindings.find(
        (binding) =>
          binding.bucket === current.bucket &&
          binding.local_path === current.local_path,
      );
      if (updated) setSettingsBinding(updated);
    }
    addNotification({
      appId: "filemanager",
      appName: "Files",
      appIcon: "FolderSync",
      title: t("files.shared.settingsSavedNotificationTitle"),
      message: t("files.shared.settingsSavedNotificationMessage"),
      isRead: false,
    });
  }, [addNotification, refresh, settingsBinding, t]);

  const empty = bindings !== null && bindings.length === 0;

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Header row */}
      <div
        className="px-5 py-3 flex items-center gap-2 flex-shrink-0 flex-wrap"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        <div className="flex-1 min-w-0 flex items-center gap-2">
          <FolderSync size={14} className="text-[var(--accent-primary)]" />
          <div className="text-sm font-semibold text-[var(--text-primary)]">
            Shared folders
          </div>
          {bindings && (
            <span
              className="text-[11px]"
              style={{ color: "var(--text-secondary)" }}
            >
              · {bindings.length} binding{bindings.length === 1 ? "" : "s"}
            </span>
          )}
        </div>
        <button
          onClick={() => setBindModalOpen(true)}
          disabled={sharingBlocked}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold text-white transition-colors disabled:opacity-60"
          style={{ background: "var(--accent-primary)" }}
        >
          <Plus size={12} />
          Bind new folder
        </button>
        <button
          onClick={onSyncNow}
          disabled={sharingBlocked}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] transition-colors disabled:opacity-60"
          style={{
            background: "var(--bg-hover, rgba(255,255,255,0.04))",
            border: "1px solid var(--border-default)",
            color: "var(--text-secondary)",
          }}
        >
          {syncInFlight ? (
            <Loader2 size={11} className="animate-spin" />
          ) : (
            <FolderSync size={11} />
          )}
          Refresh pod sign-in
        </button>
        <button
          onClick={onOpenCache}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] transition-colors"
          style={{
            background: "var(--bg-hover, rgba(255,255,255,0.04))",
            border: "1px solid var(--border-default)",
            color: "var(--text-secondary)",
          }}
        >
          <HardDriveDownload size={11} />
          Open cache
        </button>
        <button
          onClick={refresh}
          disabled={listing}
          aria-label="Refresh bindings"
          title="Refresh bindings"
          className="flex items-center gap-1.5 px-2 py-1.5 rounded-md text-[11px] transition-colors disabled:opacity-60"
          style={{
            background: "var(--bg-hover, rgba(255,255,255,0.04))",
            border: "1px solid var(--border-default)",
            color: "var(--text-secondary)",
          }}
        >
          {listing ? (
            <Loader2 size={11} className="animate-spin" />
          ) : (
            <RefreshCw size={11} />
          )}
        </button>
      </div>

      {listErr && (
        <div
          className="m-4 p-3 rounded-md text-xs flex items-start gap-2"
          style={{
            background: "rgba(244,67,54,0.10)",
            border: "1px solid rgba(244,67,54,0.30)",
            color: "#FFCDD2",
          }}
        >
          <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
          <span>Couldn't list shared folders: {listErr}</span>
        </div>
      )}

      {openCacheErr && (
        <div
          className="m-4 p-3 rounded-md text-xs flex items-start gap-2"
          style={{
            background: "rgba(244,67,54,0.10)",
            border: "1px solid rgba(244,67,54,0.30)",
            color: "#FFCDD2",
          }}
        >
          <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
          <span>Couldn't open cache folder: {openCacheErr}</span>
        </div>
      )}

      {sharingPaused && (
        <div
          className="mx-4 mt-4 p-3 rounded-md text-xs flex items-start gap-2"
          style={{
            background: "rgba(255,193,7,0.10)",
            border: "1px solid rgba(255,193,7,0.30)",
            color: "#FFE082",
          }}
        >
          <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
          <span>
            Sharing is paused in Settings → Sharing. Existing bindings are
            read-only; bind and refresh actions are disabled.
          </span>
        </div>
      )}

      {(garageWarning || tunnelConnectErr) && (
        <div
          className="mx-4 mt-4 p-3 rounded-md text-xs flex items-start justify-between gap-3"
          style={{
            background: "rgba(255,193,7,0.10)",
            border: "1px solid rgba(255,193,7,0.30)",
            color: "#FFE082",
          }}
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
            <span>
              {garageWarning}
              {tunnelConnectErr ? ` ${tunnelConnectErr}` : ""}
            </span>
          </div>
          {garageWarning && (
            <button
              type="button"
              onClick={onConnectTunnel}
              disabled={tunnelConnecting}
              className="px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap disabled:opacity-60 flex items-center gap-1"
              style={{
                background: "rgba(255,255,255,0.08)",
                border: "1px solid rgba(255,255,255,0.18)",
                color: "var(--text-primary)",
              }}
              title="Opens the native Tytus connect flow. macOS may ask for Touch ID/admin permission."
            >
              {tunnelConnecting ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <LinkIcon size={12} />
              )}
              Connect tunnel
            </button>
          )}
        </div>
      )}

      {/* Sync-now inline progress */}
      {syncErr && (
        <div
          className="mx-4 mt-4 p-3 rounded-md text-xs flex items-start gap-2"
          style={{
            background: "rgba(244,67,54,0.10)",
            border: "1px solid rgba(244,67,54,0.30)",
            color: "#FFCDD2",
          }}
        >
          <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
          <span>Couldn't start sync: {syncErr}</span>
        </div>
      )}
      {syncJob && (
        <SyncStreamPane
          status={syncStream.status}
          lines={syncStream.lines}
          exitCode={syncStream.exitCode}
        />
      )}

      <div className="flex-1 overflow-y-auto custom-scrollbar p-4">
        {bindings === null && listing && (
          <div className="h-full flex flex-col items-center justify-center text-center text-[var(--text-secondary)]">
            <Loader2
              size={20}
              className="animate-spin mb-2 text-[var(--accent-primary)]"
            />
            <div className="text-xs">Loading bindings…</div>
          </div>
        )}

        {empty && (
          <div className="h-full flex flex-col items-center justify-center text-center text-[var(--text-secondary)]">
            <div
              className="w-14 h-14 rounded-full flex items-center justify-center mb-3"
              style={{
                background: "rgba(124,77,255,0.10)",
                border: "1px solid rgba(124,77,255,0.25)",
              }}
            >
              <FolderSync size={22} className="text-[var(--accent-primary)]" />
            </div>
            <div className="text-sm">No shared folders yet.</div>
            <div className="text-[11px] mt-1 max-w-[360px] leading-relaxed">
              Bind a Mac folder to share it with your pods.
            </div>
            <button
              onClick={() => setBindModalOpen(true)}
              disabled={sharingBlocked}
              className="mt-4 flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold text-white transition-colors disabled:opacity-60"
              style={{ background: "var(--accent-primary)" }}
            >
              <Plus size={12} />
              Bind new folder
            </button>
          </div>
        )}

        {bindings && bindings.length > 0 && (
          <div className="flex flex-col gap-3">
            {bindings.map((b) => (
              <BindingCard
                key={`${b.bucket}-${b.local_path}`}
                binding={b}
                onOpen={() => onOpenBinding(b)}
                onSettings={() => setSettingsBinding(b)}
                onSyncNow={() => onSyncBindingNow(b)}
                syncDisabled={
                  sharingBlocked || Boolean(b.sync_status?.active) ||
                  (syncInFlight && syncBindingKey !== sharedBindingKey(b))
                }
                syncInFlight={syncInFlight && syncBindingKey === sharedBindingKey(b)}
                onRemove={() => onRemoveBinding(b)}
                removeDisabled={sharingBlocked}
                openErr={openErrByPath[b.local_path] ?? null}
                targetsLabel={formatShareTargetsForPods(
                  b.pods_provisioned,
                  shareTargets,
                  b.targets ?? [],
                )}
              />
            ))}
          </div>
        )}
      </div>

      {bindModalOpen && (
        <BindFolderModal
          agents={agents}
          included={included}
          bindings={bindings ?? []}
          client={client}
          onCancel={() => setBindModalOpen(false)}
          onSuccess={onBindSuccess}
          defaults={sharingDefaults}
          syncBlocked={sharingBlocked}
          pauseReason={
            sharingPaused
              ? "Sharing is paused in Settings → Sharing."
              : garageWarning
                ? garageWarning
              : undefined
          }
        />
      )}
      {settingsBinding && (
        <SharedFolderSettingsModal
          binding={settingsBinding}
          agents={agents}
          included={included}
          client={client}
          onCancel={() => setSettingsBinding(null)}
          onSuccess={onSettingsSuccess}
          syncBlocked={sharingBlocked}
          pauseReason={
            sharingPaused
              ? "Sharing is paused in Settings → Sharing."
              : garageWarning
                ? garageWarning
                : undefined
          }
        />
      )}
    </div>
  );
};

// ============================================================
// SyncStreamPane — small inline progress for credential refresh
// ============================================================

const SyncStreamPane: FC<{
  status: string;
  lines: string[];
  exitCode: number | null;
}> = ({ status, lines, exitCode }) => {
  const visibleLines = lines.filter((l) => l.length > 0);
  const last =
    visibleLines.length > 0 ? visibleLines[visibleLines.length - 1] : null;

  let color = "#9E9E9E";
  if (status === "success") color = "#A5D6A7";
  else if (status === "failed") color = "#FF8A80";
  else if (status === "lost") color = "#FFB74D";

  return (
    <div
      className="mx-4 mt-4 rounded-md overflow-hidden"
      style={{
        background: "#0A0A0A",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <div
        className="px-3 py-2 flex items-center gap-2 text-[11px]"
        style={{
          background: "rgba(255,255,255,0.02)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        {status === "streaming" || status === "subscribing" ? (
          <Loader2
            size={11}
            className="animate-spin text-[var(--accent-primary)]"
          />
        ) : status === "success" ? (
          <Check size={11} style={{ color }} />
        ) : (
          <AlertTriangle size={11} style={{ color }} />
        )}
        <span className="text-[var(--text-secondary)]">
          refresh pod sign-in ·{" "}
          <span style={{ color }}>
            {status}
            {exitCode !== null && ` (exit ${exitCode})`}
          </span>
        </span>
      </div>
      {last !== null && (
        <div
          className="font-mono text-[11px] px-3 py-2 truncate"
          style={{ color: "#E0E0E0" }}
        >
          {last}
        </div>
      )}
    </div>
  );
};

// ============================================================
// BindingCard — one card per binding
// ============================================================

export type SharedFolderSyncCategory =
  | "synced"
  | "syncedExcludes"
  | "failed"
  | "degraded"
  | "syncing"
  | "initialSyncing"
  | "pending"
  | "unknown";

const SYNC_CATEGORY_I18N: Record<SharedFolderSyncCategory, string> = {
  synced: "files.shared.syncStatus.synced",
  syncedExcludes: "files.shared.syncStatus.syncedExcludesApplied",
  failed: "files.shared.syncStatus.failed",
  degraded: "files.shared.syncStatus.degraded",
  syncing: "files.shared.syncStatus.syncing",
  initialSyncing: "files.shared.syncStatus.initialSyncing",
  pending: "files.shared.syncStatus.pending",
  unknown: "files.shared.syncStatus.unknown",
};

const hasExcludedDeps = (excluded: unknown): boolean =>
  !!excluded &&
  typeof excluded === "object" &&
  Object.values(excluded as Record<string, unknown>).some(
    (n) => typeof n === "number" && n > 0,
  );

/**
 * Truthful sync state (sprint 2026-06-26, Phase 4). A live in-flight sync wins;
 * otherwise we prefer the VERIFIED garagetytus endpoint health (endpoint_health)
 * over the local bisync-baseline heuristic — baseline `.lst` files persist even
 * when every sync since has failed against a dead/stale endpoint. Missing,
 * unknown, or stale health is never rendered as "synced".
 */
export const sharedFolderSyncCategory = (
  binding: Binding,
): SharedFolderSyncCategory | null => {
  const status = binding.sync_status;
  if (!status) return null;
  // Progressive bindings (sprint 2026-06-30 P4): the daemon's cursor-truth
  // state is authoritative — endpoint health is already folded in. Bisync
  // heuristics (baselines, locks) are frozen by design here and MUST NOT
  // override it: `endpoint ok` alone would be the old green lie in a new coat.
  if (status.mode === "progressive") {
    if (status.state === "synced") return "synced";
    if (status.state === "syncing" || status.state === "pending") return "syncing";
    return status.reasons?.includes("endpoint_unreachable") ? "failed" : "degraded";
  }
  // Live, in-flight sync is the most informative immediate state.
  if (status.state === "syncing") {
    return status.phase === "initial_resync" ? "initialSyncing" : "syncing";
  }
  const eh = status.endpoint_health;
  const ehTrusted = !!eh && eh.state !== "unknown" && eh.stale !== true;
  if (ehTrusted && eh) {
    if (eh.reachable === false || (eh.consecutive_failures ?? 0) >= 3) return "failed";
    if (eh.state === "failed") return "failed";
    if (eh.state === "degraded") return "degraded";
    if (eh.state === "ok") return hasExcludedDeps(eh.excluded) ? "syncedExcludes" : "synced";
    return "degraded";
  }
  if (status.state === "pending") return "pending";
  // Endpoint health missing/unknown/stale: a legacy "synced"/"attention" cannot
  // be verified, so never claim synced — surface "degraded" or "unknown".
  if (status.state === "attention") return "degraded";
  return "unknown";
};

const sharedFolderSyncStatusLabel = (
  binding: Binding,
  t: (key: string, params?: Record<string, string | number>) => string,
): string | null => {
  const cat = sharedFolderSyncCategory(binding);
  if (!cat) return null;
  return t(SYNC_CATEGORY_I18N[cat]);
};

const sharedFolderSyncStatusColor = (binding: Binding): string => {
  switch (sharedFolderSyncCategory(binding)) {
    case "synced":
    case "syncedExcludes":
      return "#A5D6A7";
    case "syncing":
    case "initialSyncing":
      return "#B39DDB";
    case "failed":
      return "#E57373";
    case "degraded":
      return "#FFB74D";
    default:
      return "#9E9E9E"; // pending / unknown
  }
};

const BindingCard: FC<{
  binding: Binding;
  onOpen: () => void;
  onSettings: () => void;
  onSyncNow: () => void;
  syncDisabled: boolean;
  syncInFlight: boolean;
  onRemove: () => void;
  removeDisabled: boolean;
  openErr: string | null;
  targetsLabel: string;
}> = ({
  binding,
  onOpen,
  onSettings,
  onSyncNow,
  syncDisabled,
  syncInFlight,
  onRemove,
  removeDisabled,
  openErr,
  targetsLabel,
}) => {
  const { t } = useI18n();
  const syncLabel = sharedFolderSyncStatusLabel(binding, t);
  const syncColor = sharedFolderSyncStatusColor(binding);
  const syncCategory = sharedFolderSyncCategory(binding);
  return (
  <div
    className="rounded-lg p-4 flex flex-col gap-2"
    style={{
      background: "rgba(255,255,255,0.02)",
      border: "1px solid var(--border-subtle)",
    }}
  >
    <div className="flex items-start gap-3">
      <div
        className="w-9 h-9 rounded-md flex items-center justify-center flex-shrink-0"
        style={{
          background: "rgba(124,77,255,0.10)",
          border: "1px solid rgba(124,77,255,0.25)",
        }}
      >
        <LinkIcon size={16} className="text-[var(--accent-primary)]" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold text-[var(--text-primary)]">
          {binding.bucket}
        </div>
        <div
          className="text-[10px] mt-0.5 truncate"
          style={{ color: "var(--text-secondary)" }}
          title={binding.slug ?? binding.bucket}
        >
          {t('files.shared.aliasValue', { alias: binding.slug ?? binding.bucket })}
        </div>
        <div
          className="font-mono text-[11px] mt-0.5 truncate"
          style={{ color: "var(--text-secondary)" }}
          title={binding.local_path}
        >
          {binding.local_path}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button
          onClick={onSyncNow}
          disabled={syncDisabled}
          title={
            binding.sync_status?.active
              ? t("files.shared.syncAlreadyRunningTitle")
              : undefined
          }
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] font-medium transition-colors disabled:opacity-60"
          style={{
            background:
              binding.sync_status?.state === "attention"
                ? "rgba(255,183,77,0.10)"
                : "var(--bg-hover, rgba(255,255,255,0.04))",
            border:
              binding.sync_status?.state === "attention"
                ? "1px solid rgba(255,183,77,0.30)"
                : "1px solid var(--border-default)",
            color:
              binding.sync_status?.state === "attention"
                ? "#FFE082"
                : "var(--text-primary)",
          }}
        >
          {syncInFlight ? (
            <Loader2 size={11} className="animate-spin" />
          ) : (
            <FolderSync size={11} />
          )}
          {binding.sync_status?.state === "attention"
            ? t("files.shared.retrySync")
            : t("files.shared.syncNow")}
        </button>
        <button
          onClick={onSettings}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] font-medium transition-colors"
          style={{
            background: "var(--bg-hover, rgba(255,255,255,0.04))",
            border: "1px solid var(--border-default)",
            color: "var(--text-primary)",
          }}
        >
          <Pencil size={11} />
          {t('files.shared.settings')}
        </button>
        <button
          onClick={onOpen}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] font-medium transition-colors"
          style={{
            background: "var(--bg-hover, rgba(255,255,255,0.04))",
            border: "1px solid var(--border-default)",
            color: "var(--text-primary)",
          }}
        >
          <FolderOpen size={11} />
          {t('common.open')}
        </button>
        <button
          onClick={onRemove}
          disabled={removeDisabled}
          title={t('files.shared.removeTitle')}
          className="flex items-center gap-1.5 px-2 py-1.5 rounded-md text-[11px] font-medium transition-colors disabled:opacity-60"
          style={{
            background: "rgba(244,67,54,0.08)",
            border: "1px solid rgba(244,67,54,0.24)",
            color: "#FFCDD2",
          }}
        >
          <Trash2 size={11} />
          {t('files.shared.remove')}
        </button>
      </div>
    </div>
    <div
      className="flex items-center gap-3 text-[11px] flex-wrap"
      style={{ color: "var(--text-secondary)" }}
    >
      <span className="inline-flex items-center gap-1">
        <FolderSync size={11} />
        {binding.auto_sync
          ? t('files.shared.autoSyncEvery', { seconds: binding.interval_sec })
          : t('files.shared.manualSync')}
      </span>
      {syncLabel && (
        <>
          <span>·</span>
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full"
            title={syncLabel}
            style={{
              color: syncColor,
              background: "rgba(124,77,255,0.08)",
              border: `1px solid ${syncColor}44`,
            }}
          >
            {syncCategory === "syncing" || syncCategory === "initialSyncing" ? (
              <Loader2 size={10} className="animate-spin" />
            ) : syncCategory === "failed" || syncCategory === "degraded" ? (
              <AlertTriangle size={10} />
            ) : syncCategory === "synced" || syncCategory === "syncedExcludes" ? (
              <Check size={10} />
            ) : (
              <FolderSync size={10} />
            )}
            {syncLabel}
          </span>
        </>
      )}
      {binding.sync_status?.mode === "progressive" && binding.sync_status?.pull_only && (
        <>
          <span>·</span>
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full"
            title={t('files.shared.pullOnlyHint')}
            style={{
              color: "#90CAF9",
              background: "rgba(33,150,243,0.08)",
              border: "1px solid #90CAF944",
            }}
          >
            {t('files.shared.pullOnly')}
          </span>
        </>
      )}
      {binding.sync_status?.reasons?.includes("local_edits_not_synced") &&
        (binding.sync_status?.local_edits?.unpushed_count ?? 0) > 0 && (
        <>
          <span>·</span>
          <span title={t('files.shared.localEditsHint')} style={{ color: "#FFB74D" }}>
            {t('files.shared.localEditsNotSynced', {
              count: binding.sync_status?.local_edits?.unpushed_count ?? 0,
            })}
          </span>
        </>
      )}
      <span>·</span>
      <span>{t('files.shared.sharedWith', { targets: targetsLabel })}</span>
    </div>
    {openErr && (
      <div
        className="mt-1 px-3 py-2 rounded-md text-[11px] flex items-start gap-2"
        style={{
          background: "rgba(244,67,54,0.10)",
          border: "1px solid rgba(244,67,54,0.30)",
          color: "#FFCDD2",
        }}
      >
        <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" />
        <span>{openErr}</span>
      </div>
    )}
  </div>
  );
};

// ============================================================
// SharedFolderSettingsModal — add pods/agents to an existing binding
// ============================================================

const normalizeProvisionPodId = (pod: string): string =>
  pod.trim().replace(/^(wannolot|tytus)-/, "");

const normalizeBindingPath = (path: string): string =>
  path.trim().replace(/\/+$/, "");

const validateSharedAlias = (alias: string): string | null => {
  const trimmed = alias.trim();
  if (trimmed.length < 1 || trimmed.length > 63) {
    return "Alias must be 1–63 characters.";
  }
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(trimmed)) {
    return "Use lowercase letters, numbers, and hyphens only. Start and end with a letter or number.";
  }
  return null;
};

const matchesSharedBinding = (
  binding: Binding,
  bucket: string,
  localPath: string,
): boolean =>
  binding.bucket === bucket &&
  normalizeBindingPath(binding.local_path) === normalizeBindingPath(localPath);

type BindFolderConflict =
  | { type: "bucket"; binding: Binding }
  | { type: "path"; binding: Binding }
  | { type: "nested"; binding: Binding };

const sharedBindingPathRelation = (
  candidatePath: string,
  existingPath: string,
): "same" | "nested" | null => {
  const candidate = normalizeBindingPath(candidatePath);
  const existing = normalizeBindingPath(existingPath);
  if (!candidate || !existing) return null;
  if (candidate === existing) return "same";
  if (`${candidate}/`.startsWith(`${existing}/`)) return "nested";
  if (`${existing}/`.startsWith(`${candidate}/`)) return "nested";
  return null;
};

const findBindFolderConflict = (
  bindings: readonly Binding[],
  localPath: string | null,
  bucket: string,
): BindFolderConflict | null => {
  const trimmedBucket = bucket.trim();
  const duplicateBucket = bindings.find((binding) => binding.bucket === trimmedBucket);
  if (duplicateBucket) return { type: "bucket", binding: duplicateBucket };
  if (!localPath) return null;
  for (const binding of bindings) {
    const relation = sharedBindingPathRelation(localPath, binding.local_path);
    if (relation === "same") return { type: "path", binding };
    if (relation === "nested") return { type: "nested", binding };
  }
  return null;
};


const provisionedSelectorsForBinding = (
  binding: Binding,
  shareTargets: readonly ShareTargetOption[],
): Set<string> => {
  const rawProvisioned = new Set([
    ...(binding.routes_provisioned ?? []),
    ...binding.pods_provisioned,
  ].map(normalizeProvisionPodId));
  const runtimeCounts = new Map<string, number>();
  for (const target of shareTargets) {
    const runtime = normalizeProvisionPodId(target.podId);
    runtimeCounts.set(runtime, (runtimeCounts.get(runtime) ?? 0) + 1);
  }
  const out = new Set<string>();
  for (const target of shareTargets) {
    const selector = normalizeProvisionPodId(target.provisionSelector);
    const runtime = normalizeProvisionPodId(target.podId);
    if (rawProvisioned.has(selector)) {
      out.add(selector);
      continue;
    }
    // Legacy sidecars only knew numeric runtime ids. That is safe only when
    // the runtime maps to a single visible target. If several agents report
    // pod_id=01, require route-aware provisioning instead of assuming all are
    // covered by wannolot-01.
    if ((runtimeCounts.get(runtime) ?? 0) <= 1 && rawProvisioned.has(runtime)) {
      out.add(selector);
    }
  }
  return out;
};

const targetStatusForBinding = (
  binding: Binding,
  target: ShareTargetOption,
): SharedFolderTargetStatus | null => {
  const statuses = binding.target_status ?? [];
  if (statuses.length === 0) return null;
  const targetRuntime = normalizeProvisionPodId(target.podId);
  const targetSelector = normalizeProvisionPodId(target.provisionSelector);
  const exact = statuses.find((status) => status.target_id === target.targetId);
  if (exact) return exact;
  const route = statuses.find((status) => status.route_id && status.route_id === target.routeId);
  if (route) return route;
  const selector = statuses.find(
    (status) =>
      status.provision_selector &&
      normalizeProvisionPodId(status.provision_selector) === targetSelector,
  );
  if (selector) return selector;
  const label = statuses.find(
    (status) =>
      status.label === target.label &&
      normalizeProvisionPodId(status.runtime_id) === targetRuntime,
  );
  if (label) return label;
  if (statuses.length === 1) {
    const only = statuses[0]!;
    if (normalizeProvisionPodId(only.runtime_id) === targetRuntime) return only;
  }
  return null;
};

const targetStatusLabel = (
  status: SharedFolderTargetStatus | null,
  provisioned: boolean,
  t: (key: string, params?: Record<string, string | number>) => string,
): string | null => {
  if (status?.state === "verified" && status.grant_verified) {
    return t("files.shared.status.verified");
  }
  if (status?.state === "grant_missing") {
    return t("files.shared.status.grantMissing");
  }
  if (status?.state === "verification_error") {
    return t("files.shared.status.needsReprovision");
  }
  if (provisioned) {
    return t("files.shared.status.selected");
  }
  return null;
};

const selectedShareTargetUpdates = (
  selectedTargets: ReadonlySet<string>,
  shareTargets: readonly ShareTargetOption[],
): SharedFolderTargetUpdate[] =>
  shareTargets
    .filter(
      (target) => target.shareCapable && selectedTargets.has(target.targetId),
    )
    .map((target) => ({
      target_id: target.targetId,
      pod_id: normalizeProvisionPodId(target.podId),
      route_id: target.routeId,
      provision_selector: normalizeProvisionPodId(target.provisionSelector),
      label: target.label,
      kind: target.kind,
      enabled: true,
    }));

const selectedProvisionSelectorsNeedingProvision = (
  selectedTargets: ReadonlySet<string>,
  shareTargets: readonly ShareTargetOption[],
  binding: Binding,
  provisionedPods: ReadonlySet<string>,
): string[] => {
  const out = new Set<string>();
  for (const target of shareTargets) {
    if (!target.shareCapable || !selectedTargets.has(target.targetId)) continue;
    const selector = normalizeProvisionPodId(target.provisionSelector);
    const status = targetStatusForBinding(binding, target);
    const sidecarProvisioned = provisionedPods.has(selector);
    const liveGrantVerified = status?.state === "verified" && status.grant_verified;
    const liveGrantNeedsRepair = status !== null && !liveGrantVerified;
    if (!sidecarProvisioned || liveGrantNeedsRepair) out.add(selector);
  }
  return Array.from(out).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
};

const SharedFolderSettingsModal: FC<{
  binding: Binding;
  agents: Agent[];
  included: IncludedPod[];
  client: DaemonClient;
  onCancel: () => void;
  onSuccess: () => void;
  syncBlocked: boolean;
  pauseReason?: string;
}> = ({
  binding,
  agents,
  included,
  client,
  onCancel,
  onSuccess,
  syncBlocked,
  pauseReason,
}) => {
  const { t } = useI18n();
  const shareTargets = useMemo(
    () => buildShareTargets(agents, included),
    [agents, included],
  );
  const provisionedTargetIds = useMemo(
    () =>
      provisionedShareTargetIds(
        binding.pods_provisioned,
        shareTargets,
        binding.targets ?? [],
      ),
    [binding.pods_provisioned, binding.targets, shareTargets],
  );
  const provisionedPods = useMemo(
    () => provisionedSelectorsForBinding(binding, shareTargets),
    [binding, shareTargets],
  );
  const [selectedTargets, setSelectedTargets] = useState<Set<string>>(
    () => new Set(provisionedTargetIds),
  );
  const [submitting, setSubmitting] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [submitErr, setSubmitErr] = useState<string | null>(null);
  const [job, setJob] = useState<{ id: string } | null>(null);
  const [activePod, setActivePod] = useState<string | null>(null);
  const [pendingPods, setPendingPods] = useState<string[]>([]);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [aliasDraft, setAliasDraft] = useState(
    binding.slug ?? binding.bucket,
  );

  useEffect(() => {
    setSelectedTargets(new Set(provisionedTargetIds));
    setAliasDraft(binding.slug ?? binding.bucket);
  }, [binding.bucket, binding.slug, provisionedTargetIds]);

  useEffect(() => {
    if (savedAt === null) return;
    const timer = window.setTimeout(() => setSavedAt(null), 3500);
    return () => window.clearTimeout(timer);
  }, [savedAt]);

  const streamUrl = job ? client.jobStreamUrl(job.id) : null;
  const stream = useJobStream({
    url: streamUrl,
    lateSubscribeDeadlineMs: 15000,
    streamDropGraceMs: 30000,
  });
  const done =
    stream.status === "success" ||
    stream.status === "failed" ||
    stream.status === "lost";
  const inFlight = submitting || recovering || (job !== null && !done);
  const aliasErr = validateSharedAlias(aliasDraft);
  const aliasChanged = aliasDraft.trim() !== (binding.slug ?? binding.bucket);

  const startProvision = useCallback(
    async (pod: string) => {
      setSubmitting(true);
      setSubmitErr(null);
      setActivePod(pod);
      const r = await client.postSharedFoldersProvisionPod({
        pod,
        // The daemon expands this current binding with other buckets selected
        // for the same exact route/runtime. It no longer treats an empty list
        // as "grant every cached shared folder globally".
        buckets: [binding.bucket],
        no_restart: true,
      });
      setSubmitting(false);
      if (!r.ok) {
        setJob(null);
        setActivePod(null);
        setSubmitErr(r.error.message);
        return;
      }
      setJob({ id: r.value.job_id });
    },
    [binding.bucket, client],
  );

  const startNext = useCallback(
    (queue: string[]) => {
      const [next, ...rest] = queue;
      if (!next) {
        onSuccess();
        return;
      }
      setPendingPods(rest);
      void startProvision(next);
    },
    [onSuccess, startProvision],
  );

  const recoverCompletedSettingsProvision = useCallback(async (): Promise<
    "recovered" | "not_found"
  > => {
    setRecovering(true);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const r = await client.getSharedFolders();
      if (r.ok) {
        const updated = r.value.bindings.find((candidate) =>
          matchesSharedBinding(candidate, binding.bucket, binding.local_path),
        );
        if (updated) {
          const selectedPods = selectedTargetPodIds(selectedTargets, shareTargets);
          const provisioned = provisionedSelectorsForBinding(updated, shareTargets);
          const allSelectedPodsProvisioned = selectedPods.every((pod) =>
            provisioned.has(normalizeProvisionPodId(pod)),
          );
          if (allSelectedPodsProvisioned) {
            setRecovering(false);
            setJob(null);
            setActivePod(null);
            setSubmitErr(null);
            setSavedAt(Date.now());
            onSuccess();
            return "recovered";
          }
        }
      }
      if (attempt < 7) {
        await new Promise((resolve) => window.setTimeout(resolve, 800));
      }
    }
    setRecovering(false);
    return "not_found";
  }, [
    binding.bucket,
    binding.local_path,
    client,
    onSuccess,
    selectedTargets,
    shareTargets,
  ]);

  const lastHandledRef = useRef<string | null>(null);
  useEffect(() => {
    if (!job || !done) return;
    const key = `${job.id}:${stream.status}`;
    if (lastHandledRef.current === key) return;
    lastHandledRef.current = key;
    if (stream.status === "success") {
      setJob(null);
      setActivePod(null);
      startNext(pendingPods);
      return;
    }
    const code = stream.exitCode;
    if (stream.status === "failed") {
      setSubmitErr(`Provision job failed${code !== null ? ` (exit ${code})` : ""}.`);
      setActivePod(null);
      return;
    }
    void recoverCompletedSettingsProvision().then((result) => {
      if (result === "recovered") return;
      setSubmitErr("Lost connection to provision job.");
      setActivePod(null);
    });
  }, [
    done,
    job,
    pendingPods,
    recoverCompletedSettingsProvision,
    startNext,
    stream.exitCode,
    stream.status,
  ]);

  const onToggleTarget = useCallback((target: ShareTargetOption) => {
    if (!target.shareCapable) return;
    setSavedAt(null);
      setSelectedTargets((prev) => {
        const next = new Set(prev);
        if (next.has(target.targetId)) next.delete(target.targetId);
        else next.add(target.targetId);
        return next;
      });
    },
    [],
  );

  const onSave = useCallback(async () => {
    if (syncBlocked || inFlight) return;
    if (aliasErr) {
      setSubmitErr(aliasErr);
      return;
    }
    const selectedPods = selectedTargetPodIds(selectedTargets, shareTargets);
    setSubmitting(true);
    setSubmitErr(null);
    if (aliasChanged) {
      const aliasResult = await client.postSharedFoldersUpdateAlias({
        bucket: binding.bucket,
        local_path: binding.local_path,
        slug: aliasDraft.trim(),
      });
      if (!aliasResult.ok) {
        setSubmitting(false);
        setSubmitErr(aliasResult.error.message);
        return;
      }
    }
    const updateResult = await client.postSharedFoldersUpdateTargets({
      bucket: binding.bucket,
      local_path: binding.local_path,
      pods: selectedPods,
      targets: selectedShareTargetUpdates(selectedTargets, shareTargets),
    });
    setSubmitting(false);
    if (!updateResult.ok) {
      setSubmitErr(updateResult.error.message);
      return;
    }
    setSavedAt(Date.now());
    // Agent selection is policy, while pod-side Garage credentials are live
    // state. Re-provision if the sidecar has never recorded this route OR the
    // live verifier says the selected route has grant_missing / verification_error.
    // This repairs old bindings whose sidecar looked provisioned but agents
    // could not actually access the bucket.
    const podsNeedingProvision = selectedProvisionSelectorsNeedingProvision(
      selectedTargets,
      shareTargets,
      binding,
      provisionedPods,
    );
    if (podsNeedingProvision.length === 0) {
      onSuccess();
      return;
    }
    lastHandledRef.current = null;
    startNext(podsNeedingProvision);
  }, [
    aliasChanged,
    aliasDraft,
    aliasErr,
    inFlight,
    binding.bucket,
    binding.local_path,
    client,
    onSuccess,
    provisionedPods,
    selectedTargets,
    shareTargets,
    startNext,
    syncBlocked,
  ]);

  return (
    <div
      className="fixed inset-0 z-[6000] flex items-center justify-center"
      style={{ background: "rgba(0,0,0,0.55)", backdropFilter: "blur(6px)" }}
    >
      <div
        className="w-[520px] max-h-[90vh] rounded-xl flex flex-col overflow-hidden"
        style={{
          background: "var(--bg-window, #1E1E1E)",
          border: "1px solid var(--border-subtle)",
          boxShadow: "0 24px 64px rgba(0,0,0,0.55)",
        }}
      >
        <div
          className="px-5 py-3 flex items-center justify-between flex-shrink-0"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[var(--text-primary)]">
              {t('files.shared.settingsTitle')}
            </div>
            <div
              className="text-[11px] font-mono truncate"
              style={{ color: "var(--text-secondary)" }}
              title={binding.local_path}
            >
              {binding.bucket} · {binding.local_path}
            </div>
          </div>
          <button
            onClick={onCancel}
            disabled={inFlight}
            aria-label="Close"
            className="p-1 rounded-sm transition-colors disabled:opacity-60"
            style={{ color: "var(--text-secondary)" }}
          >
            <X size={14} />
          </button>
        </div>

        <div className="px-5 py-4 flex flex-col gap-4 overflow-y-auto custom-scrollbar">
          <div className="flex flex-col gap-1.5">
            <label
              className="text-[11px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {t('files.shared.aliasLabel')}
            </label>
            <input
              value={aliasDraft}
              onChange={(event) => {
                setAliasDraft(event.target.value.trim().toLowerCase());
                setSavedAt(null);
              }}
              disabled={inFlight}
              className="px-3 py-2 rounded-md text-xs font-mono outline-none disabled:opacity-60"
              style={{
                background: "var(--bg-input, rgba(255,255,255,0.04))",
                border: `1px solid ${aliasErr ? "rgba(244,67,54,0.45)" : "var(--border-default)"}`,
                color: "var(--text-primary)",
              }}
              placeholder="shared"
            />
            <div
              className="text-[10px]"
              style={{ color: aliasErr ? "#FFCDD2" : "var(--text-disabled)" }}
            >
              {aliasErr ??
                "Agents see this folder under the shared workspace using this alias. Renaming it does not rename or delete files on your Mac."}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              className="text-[11px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {t('files.shared.shareWithPodsAgents')}
            </label>
            <div className="flex flex-col gap-1.5">
              {shareTargets.length === 0 ? (
                <div
                  className="text-[11px]"
                  style={{ color: "var(--text-disabled)" }}
                >
                  No allocated pods or agents.
                </div>
              ) : (
                shareTargets.map((target) => {
                  const checked = selectedTargets.has(target.targetId);
                  const provisioned = provisionedTargetIds.has(target.targetId);
                  const liveStatus = targetStatusForBinding(binding, target);
                  const liveStatusLabel = targetStatusLabel(liveStatus, provisioned, t);
                  const disabled = inFlight || !target.shareCapable;
	                  return (
	                    <label
	                      key={target.targetId}
	                      className="flex items-start gap-2 text-xs cursor-pointer"
	                      style={{
	                        color: target.shareCapable
	                          ? "var(--text-primary)"
	                          : "var(--text-disabled)",
	                      }}
	                    >
                      <input
                        className="mt-0.5"
                        type="checkbox"
                        checked={checked}
                        onChange={() => onToggleTarget(target)}
	                        disabled={disabled}
	                      />
                      <span className="min-w-0">
                        <span className="block truncate">{target.label}</span>
                        <span
                          className="block text-[10px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {target.disabledReason ?? target.details}
                          {liveStatusLabel ? ` · ${liveStatusLabel}` : ""}
                        </span>
                      </span>
                    </label>
                  );
                })
              )}
            </div>
            <div
              className="text-[10px]"
              style={{ color: "var(--text-disabled)" }}
            >
              Pick the agents that may use this shared folder. Agents on the
              same physical runtime share one mounted filesystem, but this
              policy is saved per agent.
            </div>
          </div>

          {syncBlocked && !job && (
            <div
              className="px-3 py-2 rounded-md text-[11px] flex items-start gap-2"
              style={{
                background: "rgba(255,193,7,0.10)",
                border: "1px solid rgba(255,193,7,0.30)",
                color: "#FFE082",
              }}
            >
              <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" />
              <span>
                {pauseReason ??
                  "Another shared-folders job is in flight. Wait for it to finish."}
              </span>
            </div>
          )}

          {submitErr && (
            <div
              className="px-3 py-2 rounded-md text-[11px] flex items-start gap-2"
              style={{
                background: "rgba(244,67,54,0.10)",
                border: "1px solid rgba(244,67,54,0.30)",
                color: "#FFCDD2",
              }}
            >
              <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" />
              <span>{submitErr}</span>
            </div>
          )}

          {savedAt !== null && !submitErr && !job && (
            <div
              className="px-3 py-2 rounded-md text-[11px] flex items-start gap-2"
              style={{
                background: "rgba(76,175,80,0.10)",
                border: "1px solid rgba(76,175,80,0.30)",
                color: "#C8E6C9",
              }}
            >
              <Check size={12} className="flex-shrink-0 mt-0.5" />
              <span>{t("files.shared.settingsSavedInline")}</span>
            </div>
          )}

          {job && (
            <div
              className="rounded-md overflow-hidden"
              style={{
                background: "#0A0A0A",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div
                className="px-3 py-2 flex items-center gap-2 text-[11px]"
                style={{
                  background: "rgba(255,255,255,0.02)",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                {!done ? (
                  <Loader2
                    size={11}
                    className="animate-spin text-[var(--accent-primary)]"
                  />
                ) : stream.status === "success" ? (
                  <Check size={11} style={{ color: "#A5D6A7" }} />
                ) : (
                  <AlertTriangle size={11} style={{ color: "#FF8A80" }} />
                )}
                <span className="text-[var(--text-secondary)]">
                  provision {activePod ?? ""} ·{" "}
                  <span
                    style={{
                      color:
                        stream.status === "success"
                          ? "#A5D6A7"
                          : stream.status === "failed"
                            ? "#FF8A80"
                            : stream.status === "lost"
                              ? "#FFB74D"
                              : "#9E9E9E",
                    }}
                  >
                    {stream.status}
                    {stream.exitCode !== null && ` (exit ${stream.exitCode})`}
                  </span>
                </span>
              </div>
              <ul
                className="font-mono text-[11px] leading-relaxed p-3 m-0 max-h-[180px] overflow-y-auto"
                style={{ color: "#E0E0E0", listStyle: "none" }}
              >
                {stream.lines
                  .filter((line) => line.length > 0)
                  .map((line, i) => (
                    <li key={`${i}-${line}`} className="truncate">
                      {line}
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </div>

        <div
          className="px-5 py-3 flex items-center justify-end gap-2 flex-shrink-0"
          style={{ borderTop: "1px solid var(--border-subtle)" }}
        >
          <button
            onClick={onCancel}
            disabled={inFlight}
            className="px-3 py-1.5 rounded-md text-xs font-medium transition-colors disabled:opacity-60"
            style={{
              background: "transparent",
              color: "var(--text-primary)",
              border: "1px solid var(--border-default)",
            }}
          >
            Cancel
          </button>
          <button
            onClick={onSave}
            disabled={inFlight || syncBlocked || aliasErr !== null}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md text-xs font-semibold text-white transition-colors disabled:opacity-60"
            style={{ background: "var(--accent-primary)" }}
          >
            {inFlight && <Loader2 size={12} className="animate-spin" />}
            {recovering ? "Verifying…" : "Save settings"}
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================================
// BindFolderModal — pick path + bucket + pods + auto-sync
// ============================================================

interface BindFolderModalProps {
  agents: Agent[];
  included: IncludedPod[];
  bindings: Binding[];
  client: DaemonClient;
  onCancel: () => void;
  onSuccess: () => void;
  defaults: SharingDefaults | null;
  syncBlocked: boolean;
  pauseReason?: string;
}

const BindFolderModal: FC<BindFolderModalProps> = ({
  agents,
  included,
  bindings,
  client,
  onCancel,
  onSuccess,
  defaults,
  syncBlocked,
  pauseReason,
}) => {
  const { t } = useI18n();
  const [localPath, setLocalPath] = useState<string | null>(
    defaults?.default_local_root ?? null,
  );
  const [picking, setPicking] = useState(false);
  const [pickErr, setPickErr] = useState<string | null>(null);

  const [bucket, setBucket] = useState(defaults?.default_bucket ?? "shared");
  const [bucketTouched, setBucketTouched] = useState(false);

  const shareTargets = useMemo(
    () => buildShareTargets(agents, included),
    [agents, included],
  );

  // Selected UI target ids. Payloads still dedupe to physical pod ids because
  // garagetytus provisions a runtime container, not individual agent routes.
  const [selectedTargets, setSelectedTargets] = useState<Set<string>>(
    new Set(),
  );
  const targetDefaultsSetRef = useRef(false);
  const [autoSync, setAutoSync] = useState(
    defaults?.default_auto_sync ?? true,
  );

  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [job, setJob] = useState<{ id: string } | null>(null);

  const streamUrl = job ? client.jobStreamUrl(job.id) : null;
  const stream = useJobStream({ url: streamUrl });
  const done =
    stream.status === "success" ||
    stream.status === "failed" ||
    stream.status === "lost";
  const inFlight = submitting || recovering || (job !== null && !done);

  useEffect(() => {
    if (targetDefaultsSetRef.current || shareTargets.length === 0) return;
    targetDefaultsSetRef.current = true;
    const defaultTargets = shareTargets
      .filter((target) => target.kind === "agent" && target.shareCapable)
      .map((target) => target.targetId);
    setSelectedTargets(new Set(defaultTargets));
  }, [shareTargets]);

  const bucketErr = bucketTouched ? validateBucket(bucket) : null;
  const bindConflict = useMemo(
    () => findBindFolderConflict(bindings, localPath, bucket),
    [bindings, bucket, localPath],
  );
  const bindConflictMessage = useMemo(() => {
    if (!bindConflict) return null;
    if (bindConflict.type === "bucket") {
      return t("files.shared.bindConflictBucket", {
        bucket: bindConflict.binding.bucket,
        path: bindConflict.binding.local_path,
      });
    }
    if (bindConflict.type === "path") {
      return t("files.shared.bindConflictPath", {
        bucket: bindConflict.binding.bucket,
      });
    }
    return t("files.shared.bindConflictNested", {
      bucket: bindConflict.binding.bucket,
      path: bindConflict.binding.local_path,
    });
  }, [bindConflict, t]);
  const selectedPods = selectedTargetPodIds(selectedTargets, shareTargets);
  const selectedTargetUpdates = useMemo(
    () => selectedShareTargetUpdates(selectedTargets, shareTargets),
    [selectedTargets, shareTargets],
  );

  const persistTargetSelection = useCallback(async (): Promise<boolean> => {
    if (!localPath) return false;
    const r = await client.postSharedFoldersUpdateTargets({
      bucket,
      local_path: localPath,
      pods: selectedPods,
      targets: selectedTargetUpdates,
    });
    if (!r.ok) {
      setSubmitErr(r.error.message);
      return false;
    }
    return true;
  }, [bucket, client, localPath, selectedPods, selectedTargetUpdates]);

  const findRecoveredBinding = useCallback(async (): Promise<Binding | null> => {
    if (!localPath) return null;
    // EventSource can report `lost` while the daemon-side helper is still
    // finishing pod provisioning + sidecar writes. Route-aware shared-folder
    // binds can legitimately take ~20s because Lisa/Claus/Hermie are
    // provisioned as separate route selectors. Poll long enough for that
    // background success path before telling the user the bind failed.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const r = await client.getSharedFolders();
      if (r.ok) {
        const binding = r.value.bindings.find((candidate) =>
          matchesSharedBinding(candidate, bucket, localPath),
        );
        if (binding) return binding;
      }
      if (attempt < 19) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
      }
    }
    return null;
  }, [bucket, client, localPath]);

  const recoverCompletedBind = useCallback(async (): Promise<
    "recovered" | "not_found" | "error"
  > => {
    setRecovering(true);
    const binding = await findRecoveredBinding();
    if (!binding) {
      setRecovering(false);
      return "not_found";
    }
    // Binding registration is the user-visible completion boundary. Initial
    // file sync and route grant verification can continue in the background and
    // are reflected on the Shared Folders card via sync_status/target_status.
    // Waiting for every selected pod to verify here is what left the dialog
    // stuck on "bind · streaming" even though refresh already showed the folder.
    const ok = await persistTargetSelection();
    setRecovering(false);
    if (ok) onSuccess();
    return ok ? "recovered" : "error";
  }, [findRecoveredBinding, onSuccess, persistTargetSelection]);

  // Close modal on stream success. If the stream reports failed/lost after the
  // helper already wrote the binding sidecar, recover by persisting the
  // per-agent target policy instead of forcing the user to reopen Settings and
  // save a second time.
  const lastHandledRef = useRef<string | null>(null);
  const bindRegistrationRecoveryStartedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!job) return;
    if (bindRegistrationRecoveryStartedRef.current === job.id) return;
    bindRegistrationRecoveryStartedRef.current = job.id;
    void recoverCompletedBind();
  }, [job, recoverCompletedBind]);
  useEffect(() => {
    if (!job) return;
    if (lastHandledRef.current === stream.status) return;
    if (done) {
      lastHandledRef.current = stream.status;
      if (stream.status === "success") {
        /* eslint-disable-next-line react-hooks/set-state-in-effect */
        setSubmitting(true);
        void persistTargetSelection().then((ok) => {
          setSubmitting(false);
          if (ok) onSuccess();
        });
      } else {
        // Failure / lost → first check whether the bind actually completed and
        // only the stream fell over. If not recoverable, keep the modal open
        // with a clear error.
        const code = stream.exitCode;
        void recoverCompletedBind().then((result) => {
          if (result === "recovered" || result === "error") return;
          setSubmitErr(
            stream.status === "failed"
              ? `Bind job failed${code !== null ? ` (exit ${code})` : ""}.`
              : "Lost connection to bind job.",
          );
        });
      }
    }
  }, [
    done,
    job,
    onSuccess,
    persistTargetSelection,
    recoverCompletedBind,
    stream.exitCode,
    stream.status,
  ]);

  const canSubmit =
    localPath !== null &&
    bucket.length > 0 &&
    validateBucket(bucket) === null &&
    bindConflict === null &&
    selectedPods.length > 0 &&
    !inFlight &&
    !syncBlocked;

  const onPick = useCallback(async () => {
    setPicking(true);
    setPickErr(null);
    const r = await client.postSharedFoldersPickFolder();
    setPicking(false);
    if (!r.ok) {
      setPickErr(r.error.message);
      return;
    }
    if ("cancelled" in r.value) {
      // User dismissed — leave existing path untouched.
      return;
    }
    setLocalPath(r.value.path);
    setBucket(bucketNameFromLocalPath(r.value.path));
    setBucketTouched(false);
  }, [client]);

  const onToggleTarget = useCallback((target: ShareTargetOption) => {
    if (!target.shareCapable) return;
    setSelectedTargets((prev) => {
      const next = new Set(prev);
      if (next.has(target.targetId)) next.delete(target.targetId);
      else next.add(target.targetId);
      return next;
    });
  }, []);

  const onSubmit = useCallback(async () => {
    if (!localPath) return;
    setBucketTouched(true);
    if (validateBucket(bucket) !== null || bindConflict !== null) return;
    setSubmitting(true);
    setSubmitErr(null);
    setRecovering(false);
    setJob(null);
    lastHandledRef.current = null;
    const payload: {
      local_path: string;
      bucket: string;
      pods?: string[];
      auto_sync?: boolean;
    } = {
      local_path: localPath,
      bucket,
      auto_sync: autoSync,
    };
    payload.pods = selectedPods;
    const r = await client.postSharedFoldersBind(payload);
    setSubmitting(false);
    if (!r.ok) {
      setSubmitErr(r.error.message);
      return;
    }
    setJob({ id: r.value.job_id });
  }, [client, localPath, bucket, bindConflict, selectedPods, autoSync]);

  return (
    <div
      className="fixed inset-0 z-[6000] flex items-center justify-center"
      style={{ background: "rgba(0,0,0,0.55)", backdropFilter: "blur(6px)" }}
    >
      <div
        className="w-[520px] max-h-[90vh] rounded-xl flex flex-col overflow-hidden"
        style={{
          background: "var(--bg-window, #1E1E1E)",
          border: "1px solid var(--border-subtle)",
          boxShadow: "0 24px 64px rgba(0,0,0,0.55)",
        }}
      >
        <div
          className="px-5 py-3 flex items-center justify-between flex-shrink-0"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="text-sm font-semibold text-[var(--text-primary)]">
            Bind shared folder
          </div>
          <button
            onClick={onCancel}
            disabled={inFlight}
            aria-label="Close"
            className="p-1 rounded-sm transition-colors disabled:opacity-60"
            style={{ color: "var(--text-secondary)" }}
          >
            <X size={14} />
          </button>
        </div>

        <div className="px-5 py-4 flex flex-col gap-4 overflow-y-auto custom-scrollbar">
          {/* Local folder */}
          <div className="flex flex-col gap-1.5">
            <label
              className="text-[11px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              Local folder
            </label>
            <div className="flex items-center gap-2">
              <div
                className="flex-1 min-w-0 px-3 py-2 rounded-md text-xs font-mono truncate"
                style={{
                  background: "var(--bg-input, rgba(255,255,255,0.04))",
                  color: localPath
                    ? "var(--text-primary)"
                    : "var(--text-disabled)",
                  border: "1px solid var(--border-default)",
                }}
                title={localPath ?? undefined}
              >
                {localPath ?? "No folder picked"}
              </div>
              <button
                onClick={onPick}
                disabled={picking || inFlight}
                className="flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium transition-colors disabled:opacity-60"
                style={{
                  background: "var(--bg-hover, rgba(255,255,255,0.04))",
                  border: "1px solid var(--border-default)",
                  color: "var(--text-primary)",
                }}
              >
                {picking ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <FolderOpen size={12} />
                )}
                Choose folder…
              </button>
            </div>
            {pickErr && (
              <div className="text-[11px]" style={{ color: "#FF8A80" }}>
                Couldn't open picker: {pickErr}
              </div>
            )}
          </div>

          {/* Bucket name */}
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="tytus-bucket-name"
              className="text-[11px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              Bucket name
            </label>
            <input
              id="tytus-bucket-name"
              type="text"
              value={bucket}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setBucket(e.target.value)}
              onBlur={() => setBucketTouched(true)}
              disabled={inFlight}
              className="w-full px-3 py-2 rounded-md text-xs font-mono outline-none disabled:opacity-60"
              style={{
                background: "var(--bg-input, rgba(255,255,255,0.04))",
                color: "var(--text-primary)",
                border: bucketErr
                  ? "1px solid rgba(244,67,54,0.55)"
                  : "1px solid var(--border-default)",
              }}
            />
            {bucketErr ? (
              <div className="text-[11px]" style={{ color: "#FF8A80" }}>
                {bucketErr}
              </div>
            ) : (
              <div
                className="text-[10px]"
                style={{ color: "var(--text-disabled)" }}
              >
                3–63 chars, lowercase letters, digits, dot, hyphen.
              </div>
            )}
            {bindConflictMessage ? (
              <div
                className="flex items-start gap-1.5 text-[11px]"
                style={{ color: "#FFC107" }}
              >
                <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" />
                <span>{bindConflictMessage}</span>
              </div>
            ) : null}
          </div>

          {/* Pods */}
          <div className="flex flex-col gap-1.5">
            <label
              className="text-[11px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {t('files.shared.runtimesToProvision')}
            </label>
            <div className="flex flex-col gap-1.5">
              {shareTargets.length === 0 ? (
                <div
                  className="text-[11px]"
                  style={{ color: "var(--text-disabled)" }}
                >
                  No allocated pods or agents.
                </div>
              ) : (
	                shareTargets.map((option) => {
	                  const checked = selectedTargets.has(option.targetId);
	                  const disabled = inFlight || !option.shareCapable;
	                  return (
	                    <label
	                      key={option.targetId}
	                      className="flex items-start gap-2 text-xs cursor-pointer"
	                      style={{
	                        color: option.shareCapable
	                          ? "var(--text-primary)"
	                          : "var(--text-disabled)",
	                      }}
	                    >
                      <input
                        className="mt-0.5"
                        type="checkbox"
                        checked={checked}
                        onChange={() => onToggleTarget(option)}
	                        disabled={disabled}
	                      />
                      <span className="min-w-0">
                        <span className="block truncate">{option.label}</span>
                        <span
                          className="block text-[10px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
	                          {option.disabledReason ?? option.details}
                        </span>
                      </span>
                    </label>
                  );
                })
              )}
            </div>
            <div
              className="text-[10px]"
              style={{ color: "var(--text-disabled)" }}
            >
              Pick the agents that may use this shared folder. At least one
              share-capable agent is required.
            </div>
          </div>

          {/* Auto-sync */}
          <div className="flex flex-col gap-1.5">
            <label
              className="flex items-center gap-2 text-xs cursor-pointer"
              style={{ color: "var(--text-primary)" }}
            >
              <input
                type="checkbox"
                checked={autoSync}
                onChange={(e) => setAutoSync(e.target.checked)}
                disabled={inFlight}
              />
              <span>Auto-sync</span>
            </label>
            <div
              className="text-[10px]"
              style={{ color: "var(--text-disabled)" }}
            >
              Daemon-owned launchd agent will sync at a fixed interval.
            </div>
          </div>

          {syncBlocked && !job && (
            <div
              className="px-3 py-2 rounded-md text-[11px] flex items-start gap-2"
              style={{
                background: "rgba(255,193,7,0.10)",
                border: "1px solid rgba(255,193,7,0.30)",
                color: "#FFE082",
              }}
            >
              <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" />
              <span>
                {pauseReason ??
                  "Another shared-folders job is in flight. Wait for it to finish before binding."}
              </span>
            </div>
          )}

          {submitErr && (
            <div
              className="px-3 py-2 rounded-md text-[11px] flex items-start gap-2"
              style={{
                background: "rgba(244,67,54,0.10)",
                border: "1px solid rgba(244,67,54,0.30)",
                color: "#FFCDD2",
              }}
            >
              <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" />
              <span>{submitErr}</span>
            </div>
          )}

          {recovering && !submitErr && (
            <div
              className="px-3 py-2 rounded-md text-[11px] flex items-start gap-2"
              style={{
                background: "rgba(76,175,80,0.10)",
                border: "1px solid rgba(76,175,80,0.30)",
                color: "#C8E6C9",
              }}
            >
              <Loader2 size={12} className="flex-shrink-0 mt-0.5 animate-spin" />
              <span>{t("files.shared.bindRecoveringInline")}</span>
            </div>
          )}

          {job && (
            <div
              className="rounded-md overflow-hidden"
              style={{
                background: "#0A0A0A",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div
                className="px-3 py-2 flex items-center gap-2 text-[11px]"
                style={{
                  background: "rgba(255,255,255,0.02)",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                {!done ? (
                  <Loader2
                    size={11}
                    className="animate-spin text-[var(--accent-primary)]"
                  />
                ) : stream.status === "success" ? (
                  <Check size={11} style={{ color: "#A5D6A7" }} />
                ) : (
                  <AlertTriangle size={11} style={{ color: "#FF8A80" }} />
                )}
                <span className="text-[var(--text-secondary)]">
                  bind ·{" "}
                  <span
                    style={{
                      color:
                        stream.status === "success"
                          ? "#A5D6A7"
                          : stream.status === "failed"
                            ? "#FF8A80"
                            : stream.status === "lost"
                              ? "#FFB74D"
                              : "#9E9E9E",
                    }}
                  >
                    {stream.status}
                    {stream.exitCode !== null && ` (exit ${stream.exitCode})`}
                  </span>
                </span>
              </div>
              <ul
                className="font-mono text-[11px] leading-relaxed p-3 m-0 max-h-[180px] overflow-y-auto"
                style={{ color: "#E0E0E0", listStyle: "none" }}
              >
                {stream.lines
                  .filter((l) => l.length > 0)
                  .map((line, i) => (
                    <li key={`${i}-${line}`} className="truncate">
                      {line}
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </div>

        <div
          className="px-5 py-3 flex items-center justify-end gap-2 flex-shrink-0"
          style={{ borderTop: "1px solid var(--border-subtle)" }}
        >
          <button
            onClick={onCancel}
            disabled={inFlight}
            className="px-3 py-1.5 rounded-md text-xs font-medium transition-colors disabled:opacity-60"
            style={{
              background: "transparent",
              color: "var(--text-primary)",
              border: "1px solid var(--border-default)",
            }}
          >
            Cancel
          </button>
          <button
            onClick={onSubmit}
            disabled={!canSubmit}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md text-xs font-semibold text-white transition-colors disabled:opacity-60"
            style={{ background: "var(--accent-primary)" }}
          >
            {inFlight && <Loader2 size={12} className="animate-spin" />}
            Bind folder
          </button>
        </div>
      </div>
    </div>
  );
};

export default FileManager;
