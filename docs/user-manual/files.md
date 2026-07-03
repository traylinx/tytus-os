# Files

Files is the Finder-like browser for Tytus. It covers local Tytus Home, shared folders, and pod workspaces. Use Atomek when you need an editor, markdown preview, chat context, patch previews, or local agent work against those files.

## Sources

| Source | Path | Scope |
|---|---|---|
| Tytus Home | `~/Tytus` | local user workspace |
| Inbox | `~/Tytus/Inbox` or `/app/workspace/inbox` on a pod | incoming files/tasks |
| Outbox | `~/Tytus/Outbox` | prepared files for agents/pods |
| Downloads | `~/Tytus/Downloads` or pod downloads | generated/downloaded outputs |
| Shared | configured shared folder / garagetytus binding | account-wide shared storage |
| Pod NN workspace | `/app/workspace` | selected pod filesystem |

## Normal use

- Use **Browse** for Tytus Home and source switching.
- Use **Inbox** and **Downloads** for pod-specific folders.
- Use **Shared** for account-level shared folders. Shared folders are not pod-scoped; pod selection does not change the binding list.
- Use the pod sidebar when you need `/app/workspace` on a specific pod.

## Empty folders

A missing pod inbox or downloads directory should render as a friendly empty state, not raw CLI stderr. If you see `tytus ls: no such path`, report it as a Files empty-state bug.

## Files vs Atomek

| Need | Use |
|---|---|
| Browse or move through Tytus Home, Shared, Inbox, Outbox, Downloads | Files |
| Open a local folder for editing | Atomek |
| Ask AI about the active file | Atomek chat |
| Run tests or local tools with folder context | Atomek -> Agent Team or Terminal |
| Inspect generated artifacts and patch previews | Atomek Outputs |

Files owns broad navigation. Atomek owns editing and agent interaction. Do not duplicate full editor behavior in Files.

For the complete multi-agent exchange model, read **Shared Folders** and **Tytus Resource Fabric** in Help.

## Safety

File operations must be root-anchored to the selected source. Path traversal, symlink escape, null bytes, and double-encoded traversal must be rejected by daemon-side tests before write operations ship broadly.

## Shared folders

Shared folders use the account-level sharing system. Manage global defaults and diagnostics in **Settings -> Sharing**. Use Files -> Shared for browsing/opening the configured source.

### Sync states and badges

Each shared folder shows a sync category derived from the daemon's truthful status:

- **Synced** — every enabled pod route is caught up and the storage endpoint is reachable.
- **Syncing** — events or changes are being applied right now.
- **Degraded (attention)** — something needs a look: unresolved conflicts, a route waiting on a reconcile, or stale checks.
- **Failed** — the storage endpoint is unreachable; nothing is moving.

Folders on **progressive sync** (event-driven, per-folder opt-in) additionally show:

- **Pull-only** — v1 progressive folders sync pod → computer only. Files you edit locally stay local and are counted under **local edits not synced**; they are never lost, and they upload again once two-way support lands or the folder is switched back to classic sync.
- **Local edits** — an informational count of local files that differ from what the pods last delivered.

Conflicts never overwrite your files: when pod content and local content genuinely diverge, both copies are kept and the incoming one gets a clearly marked conflict name. A daily background reconcile compares the folder against storage and reports (never deletes) anything missing or mismatched.
