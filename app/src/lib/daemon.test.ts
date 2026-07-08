import { describe, expect, it } from "vitest";
import { createDaemonClient } from "@/lib/daemon";
import { revealSecret, maskSecret } from "@/lib/secrets";
import {
  catalogFixture,
  channelsPod02Fixture,
  daemonStatusFixture,
  garagetytusStatusFixture,
  launchersFixture,
  podReadyFixture,
  podReadinessFixture,
  settingsFixture,
  sharedFoldersFixture,
  stateFixture,
} from "@/test/fixtures";
import { makeFakeFetch, networkErrorFetch } from "@/test/fakeFetch";

describe("daemon client — GET /api/state", () => {
  it("parses fixture and wraps secrets", async () => {
    const { fetch } = makeFakeFetch([
      { method: "GET", path: "/api/state", body: stateFixture },
    ]);
    const client = createDaemonClient({ fetch });
    const r = await client.getState();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.tier).toBe("operator");
    expect(r.value.units_used).toBe(2);
    expect(r.value.agents).toHaveLength(2);
    // user_key is Secret — must round-trip through revealSecret.
    expect(revealSecret(r.value.agents[0].user_key, "user_gesture")).toBe(
      "sk-tytus-user-REDACTED",
    );
    // mask gives last 4 chars.
    expect(maskSecret(r.value.agents[0].user_key)).toBe("●●●●…CTED");
  });

  it("agent.status is read through when daemon emits it (≥0.7.0)", async () => {
    // Phase 2 cont — pin the wire shape: a daemon that includes
    // `status: "ready"` (or any AgentStatus variant) on each agent
    // surfaces unchanged through the parser. Old daemons that omit
    // it still parse fine — covered implicitly by the fixture
    // (which has no `status` field).
    const stateWithStatus = {
      ...stateFixture,
      agents: stateFixture.agents.map((a, i) => ({
        ...a,
        status: i === 0 ? "ready" : "starting",
      })),
    };
    const { fetch } = makeFakeFetch([
      { method: "GET", path: "/api/state", body: stateWithStatus },
    ]);
    const client = createDaemonClient({ fetch });
    const r = await client.getState();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.agents[0].status).toBe("ready");
    expect(r.value.agents[1].status).toBe("starting");
  });

  it("agent.status absent on old-daemon fixture stays undefined (no fabrication)", async () => {
    const { fetch } = makeFakeFetch([
      { method: "GET", path: "/api/state", body: stateFixture },
    ]);
    const client = createDaemonClient({ fetch });
    const r = await client.getState();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Important: parser must NOT default to "unknown" or any other
    // string. Consumers (PodInspector, Settings PodCard) branch on
    // `agent.status === undefined` to decide whether to fall back
    // to /api/pod/ready polling.
    expect(r.value.agents[0].status).toBeUndefined();
  });

  it("classifies network failure as daemon_offline", async () => {
    const fetch = networkErrorFetch(new TypeError("fetch failed"));
    const client = createDaemonClient({ fetch });
    const r = await client.getState();
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("daemon_offline");
  });

  it("classifies AbortError as network_timeout", async () => {
    const fetch = networkErrorFetch(new DOMException("aborted", "AbortError"));
    const client = createDaemonClient({ fetch });
    const r = await client.getState();
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("network_timeout");
  });

  it("classifies malformed body as daemon_unhealthy", async () => {
    const { fetch } = makeFakeFetch([
      { method: "GET", path: "/api/state", body: { hello: "world" } },
    ]);
    const client = createDaemonClient({ fetch });
    const r = await client.getState();
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("daemon_unhealthy");
  });

  it("classifies 401 as auth_required", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/state",
        status: 401,
        body: { error: "auth required" },
      },
    ]);
    const client = createDaemonClient({ fetch });
    const r = await client.getState();
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("auth_required");
  });

  // Phase 8 — pin against the captured error-401.json / error-403.json
  // fixtures. The Provider-relayed paths (per-pod logs / doctor / soon
  // env) bubble these statuses up; we want to be sure the existing
  // auth_required mapping survives a refactor.
  it("maps fixture error-401.json to auth_required", async () => {
    const fixture = (await import("@/test/fixtures/error-401.json")).default;
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/state",
        status: 401,
        body: fixture,
      },
    ]);
    const client = createDaemonClient({ fetch });
    const r = await client.getState();
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("auth_required");
  });

  it("maps fixture error-403.json to auth_required", async () => {
    const fixture = (await import("@/test/fixtures/error-403.json")).default;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/install",
        status: 403,
        body: fixture,
      },
    ]);
    const client = createDaemonClient({ fetch });
    const r = await client.postInstall("nemoclaw", "02");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("auth_required");
    expect(r.error.status).toBe(403);
  });

  it("classifies 200 + ErrorEnvelope as logical_error", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/pod/ready?pod=",
        body: { error: "invalid pod" },
      },
    ]);
    const client = createDaemonClient({ fetch });
    const r = await client.getPodReady("");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("logical_error");
    expect(r.error.message).toBe("invalid pod");
  });

  it("classifies 400 as validation", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/channels?pod=",
        status: 400,
        body: { error: "missing or invalid pod id" },
      },
    ]);
    const client = createDaemonClient({ fetch });
    const r = await client.getChannels("");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("validation");
    expect(r.error.message).toBe("missing or invalid pod id");
  });

  it("classifies 404 as not_found", async () => {
    const { fetch } = makeFakeFetch([], { status: 404, text: "not found" });
    const client = createDaemonClient({ fetch });
    const r = await client.getState();
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("not_found");
  });
});

describe("daemon client — other GETs", () => {
  it("getDaemonStatus parses fixture", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/daemon/status",
        body: daemonStatusFixture,
      },
    ]);
    const r = await createDaemonClient({ fetch }).getDaemonStatus();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.pid).toBe(604);
    expect(r.value.running).toBe(true);
  });

  it("getStateConditional sends If-None-Match and parses ETag from 200", async () => {
    let capturedHeader: string | undefined;
    const wrap: typeof fetch = async (input, init) => {
      capturedHeader = (init?.headers as Record<string, string>)?.[
        "If-None-Match"
      ];
      return new Response(JSON.stringify(stateFixture), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          ETag: '"abc123"',
        },
      });
    };
    const client = createDaemonClient({ fetch: wrap });
    const r = await client.getStateConditional('"prev-etag"');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(capturedHeader).toBe('"prev-etag"');
    expect(r.value.notModified).toBe(false);
    expect(r.value.etag).toBe('"abc123"');
    expect(r.value.snapshot?.tier).toBe("operator");
  });

  it("getStateConditional surfaces 304 as notModified=true with no body", async () => {
    const wrap: typeof fetch = async () =>
      new Response(null, { status: 304, headers: { ETag: '"abc123"' } });
    const client = createDaemonClient({ fetch: wrap });
    const r = await client.getStateConditional('"abc123"');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.notModified).toBe(true);
    expect(r.value.snapshot).toBeNull();
    expect(r.value.etag).toBe('"abc123"');
  });

  it("getStateConditional with no prior etag omits If-None-Match", async () => {
    let capturedHeader: string | undefined = "set-by-default";
    const wrap: typeof fetch = async (_input, init) => {
      capturedHeader = (init?.headers as Record<string, string>)?.[
        "If-None-Match"
      ];
      return new Response(JSON.stringify(stateFixture), {
        status: 200,
        headers: { "Content-Type": "application/json", ETag: '"first"' },
      });
    };
    const client = createDaemonClient({ fetch: wrap });
    const r = await client.getStateConditional(null);
    expect(r.ok).toBe(true);
    expect(capturedHeader).toBeUndefined();
  });

  it("getVersion parses populated body", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/version",
        body: {
          daemon_version: "0.6.0",
          daemon_pid: 12345,
          daemon_started_at: 1714325847,
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).getVersion();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.daemon_version).toBe("0.6.0");
    expect(r.value.daemon_pid).toBe(12345);
    expect(r.value.daemon_started_at).toBe(1714325847);
    expect(calls[0]?.url).toBe("/api/version");
  });

  it("getVersion rejects malformed body (numeric version, missing pid)", async () => {
    // Pin the guard so a future daemon refactor that drops a field
    // surfaces as a parser error rather than `undefined` propagation.
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/version",
        body: { daemon_version: 6, daemon_started_at: 1714325847 },
      },
    ]);
    const r = await createDaemonClient({ fetch }).getVersion();
    expect(r.ok).toBe(false);
  });

  it("getSettings parses fixture", async () => {
    const { fetch } = makeFakeFetch([
      { method: "GET", path: "/api/settings", body: settingsFixture },
    ]);
    const r = await createDaemonClient({ fetch }).getSettings();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.autostart_tray).toBe(true);
  });

  it("getCatalog parses fixture", async () => {
    const { fetch } = makeFakeFetch([
      { method: "GET", path: "/api/catalog", body: catalogFixture },
    ]);
    const r = await createDaemonClient({ fetch }).getCatalog();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.version).toBe("2026-04-18");
  });

  it("getChannels parses fixture and includes pod query", async () => {
    let observedUrl = "";
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/channels?pod=02",
        body: channelsPod02Fixture,
        expect: (init) => {
          void init;
        },
      },
    ]);
    const wrapped: typeof fetch = async (url, init) => {
      observedUrl = typeof url === "string" ? url : (url as URL).toString();
      return fetch(url, init);
    };
    const r = await createDaemonClient({ fetch: wrapped }).getChannels("02");
    expect(r.ok).toBe(true);
    expect(observedUrl).toContain("pod=02");
  });

  it("getLaunchers parses fixture", async () => {
    const { fetch } = makeFakeFetch([
      { method: "GET", path: "/api/launchers", body: launchersFixture },
    ]);
    const r = await createDaemonClient({ fetch }).getLaunchers();
    expect(r.ok).toBe(true);
  });

  it("getLaunchers parses populated editors as {binary, name} objects", async () => {
    // Reuters: live daemon emits each editor as {binary, name} (see
    // web_server.rs handle_launchers_list). The fixture happens to be
    // empty, so this test pins the populated shape so drift back to
    // string[] (the v1 audit prose) fails fast.
    const populated = {
      editors: [
        { binary: "code", name: "VS Code" },
        { binary: "cursor", name: "Cursor" },
      ],
      terminal_available: true,
    };
    const { fetch } = makeFakeFetch([
      { method: "GET", path: "/api/launchers", body: populated },
    ]);
    const r = await createDaemonClient({ fetch }).getLaunchers();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.editors[0]?.name).toBe("VS Code");
    expect(r.value.editors[1]?.binary).toBe("cursor");
  });

  it("getLaunchers rejects legacy string[] editors", async () => {
    const legacy = { editors: ["code", "cursor"], terminal_available: true };
    const { fetch } = makeFakeFetch([
      { method: "GET", path: "/api/launchers", body: legacy },
    ]);
    const r = await createDaemonClient({ fetch }).getLaunchers();
    expect(r.ok).toBe(false);
  });

  it("canonicalizes single-digit pod ids before readiness requests", async () => {
    const fake = makeFakeFetch([
      { method: "GET", path: "/api/pod/ready?pod=01", body: podReadyFixture },
      {
        method: "GET",
        path: "/api/pods/01/readiness",
        body: { ...podReadinessFixture, pod_id: "01" },
      },
    ]);
    const client = createDaemonClient({ fetch: fake.fetch });

    const legacy = await client.getPodReady("1");
    const structured = await client.getPodReadiness("1");

    expect(legacy.ok).toBe(true);
    expect(structured.ok).toBe(true);
    expect(
      fake.calls.map((c) => {
        const url = new URL(c.url, "http://localhost");
        return url.pathname + url.search;
      }),
    ).toEqual(["/api/pod/ready?pod=01", "/api/pods/01/readiness"]);
  });

  it("getPodReady parses fixture", async () => {
    const { fetch } = makeFakeFetch([
      { method: "GET", path: "/api/pod/ready?pod=02", body: podReadyFixture },
    ]);
    const r = await createDaemonClient({ fetch }).getPodReady("02");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.ready).toBe(true);
  });

  it("getPodReadiness parses fixture", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/pods/02/readiness",
        body: podReadinessFixture,
      },
    ]);
    const r = await createDaemonClient({ fetch }).getPodReadiness("02");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.open_enabled).toBe(true);
    expect(
      r.value.stages.some(
        (s) => s.id === "tytus_bootstrap" && s.status === "ok",
      ),
    ).toBe(true);
  });

  it("getFilesList parses Tytus Home entries and encodes params", async () => {
    const body = {
      source: "tytus-home",
      path: "Projects",
      root_label: "Tytus Home",
      root_path: "/Users/sebastian/Tytus",
      readonly: false,
      entries: [
        {
          name: "README.md",
          path: "Projects/README.md",
          kind: "file",
          size: 42,
          modified_at: 1777540000,
          readonly: false,
        },
      ],
    };
    const { fetch, calls } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/files/list?source=tytus-home&path=Projects",
        body,
      },
    ]);
    const r = await createDaemonClient({ fetch }).getFilesList({
      source: "tytus-home",
      path: "Projects",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.entries[0].name).toBe("README.md");
    expect(calls[0].url).toContain("source=tytus-home");
  });

  it("getFilesList supports pod workspace query", async () => {
    const body = {
      source: "pod-workspace",
      path: "",
      root_label: "Pod 02 workspace",
      root_path: "/app/workspace",
      readonly: true,
      entries: [],
    };
    const { fetch, calls } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/files/list?source=pod-workspace&pod=02",
        body,
      },
    ]);
    const r = await createDaemonClient({ fetch }).getFilesList({
      source: "pod-workspace",
      pod: "02",
    });
    expect(r.ok).toBe(true);
    expect(calls[0].url).toContain("pod=02");
  });

  it("getSharedFolders parses fixture", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/shared-folders/list",
        body: sharedFoldersFixture,
      },
    ]);
    const r = await createDaemonClient({ fetch }).getSharedFolders();
    expect(r.ok).toBe(true);
  });

  it("getSharedFolders backfills pods_provisioned on route-only bindings", async () => {
    // Regression 2026-07-08: a schema-v3 progressive sidecar without
    // pods_provisioned blank-screened Files/Settings (unguarded .map).
    const routeOnlyBinding = {
      schema_version: 3,
      bucket: "tytus-progressive-canary",
      slug: "p6canary",
      local_path: "/tmp/p6canary/",
      auto_sync: false,
      routes_provisioned: ["r0g3", "r1adv"],
      workdir: "/tmp/workdir",
    };
    const nullPodsBinding = {
      schema_version: 2,
      bucket: "null-pods",
      slug: "null-pods",
      local_path: "/tmp/null-pods/",
      auto_sync: true,
      pods_provisioned: null,
      workdir: "/tmp/workdir2",
    };
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/shared-folders/list",
        body: {
          bindings: [
            ...sharedFoldersFixture.bindings,
            routeOnlyBinding,
            null, // garbage element must be dropped, not crash normalization
            nullPodsBinding,
          ],
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).getSharedFolders();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.bindings).toHaveLength(3);
    for (const binding of r.value.bindings) {
      expect(Array.isArray(binding.pods_provisioned)).toBe(true);
    }
    expect(r.value.bindings[1].pods_provisioned).toEqual([]);
    expect(r.value.bindings[2].pods_provisioned).toEqual([]);
    // Populated lists pass through untouched.
    expect(r.value.bindings[0].pods_provisioned).toEqual([
      "wannolot-02",
      "wannolot-04",
    ]);
  });

  it("getGaragetytusStatus parses helper health and lifecycle capability", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/garagetytus/status",
        body: garagetytusStatusFixture,
      },
    ]);
    const r = await createDaemonClient({ fetch }).getGaragetytusStatus();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.running).toBe(true);
    expect(r.value.port).toBe(3900);
    expect(r.value.lifecycle_control_available).toBe(false);
    expect(r.value.helpers[0].name).toBe("garagetytus-folder-bind");
  });

  // M3 — sprint 2026-05-21-chat-with-pods-local-cortex-parity
  it("getCortexStatus parses cloud-profile fixture", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/cortex/status",
        body: {
          profile: "cloud",
          local_port: 8098,
          local_version_pinned: null,
          local_started_at: null,
          local_token_present: false,
          local_user_id_present: false,
          internal_service_token_present: false,
          api_reachable: false,
          api_health: null,
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).getCortexStatus();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.profile).toBe("cloud");
    expect(r.value.local_port).toBe(8098);
    expect(r.value.api_reachable).toBe(false);
  });

  it("getCortexStatus parses local-active fixture with health detail", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/cortex/status",
        body: {
          profile: "local",
          local_port: 8098,
          local_version_pinned: "2026-05-17",
          local_started_at: "2026-05-21T10:00:00Z",
          local_token_present: true,
          local_user_id_present: true,
          internal_service_token_present: true,
          api_reachable: true,
          api_health: { postgres: "ok", redis: "ok", llm_config: "ok" },
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).getCortexStatus();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.profile).toBe("local");
    expect(r.value.api_reachable).toBe(true);
    expect(r.value.api_health?.postgres).toBe("ok");
    expect(r.value.local_version_pinned).toBe("2026-05-17");
  });

  it("postCortexProfile sends the profile in the body", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/cortex/profile",
        body: { ok: true, profile: "local" },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postCortexProfile("local");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.profile).toBe("local");
    // Pin the wire shape — body must contain {profile}.
    const sentBody = calls[0]?.init?.body;
    expect(sentBody).toBeDefined();
    const parsed = JSON.parse(sentBody as string);
    expect(parsed).toEqual({ profile: "local" });
  });

  it("getSharingDefaults parses global kill switch state", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/sharing/defaults",
        body: {
          schema_version: 1,
          sharing_globally_enabled: false,
          default_auto_sync: true,
          default_bucket: "shared",
          default_local_root: "/Users/foo/Tytus/Shared",
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).getSharingDefaults();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.sharing_globally_enabled).toBe(false);
    expect(r.value.default_bucket).toBe("shared");
  });

  it("getPodEnv defaults to redacted (no reveal query param)", async () => {
    const body = {
      pod_num: 2,
      agent_type: "nemoclaw",
      reveal_secrets: false,
      vars: [
        { key: "TYTUS_POD_ID", value: "02", source: "runtime" },
        { key: "OPENAI_API_KEY", value: "<redacted>", source: "channels" },
      ],
    };
    const { fetch, calls } = makeFakeFetch([
      { method: "GET", path: "/api/pod/env?pod=02", body },
    ]);
    const r = await createDaemonClient({ fetch }).getPodEnv("02");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.reveal_secrets).toBe(false);
    expect(r.value.vars).toHaveLength(2);
    // The reveal=secrets query param must NOT be present on the redacted call
    // — sending it would 403 for non-Operator users.
    expect(calls[0].url).not.toContain("reveal=secrets");
  });

  it("getPodEnv passes reveal=secrets when revealSecrets=true", async () => {
    const body = {
      pod_num: 2,
      agent_type: "nemoclaw",
      reveal_secrets: true,
      vars: [{ key: "OPENAI_API_KEY", value: "sk-real", source: "channels" }],
    };
    const { fetch, calls } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/pod/env?pod=02&reveal=secrets",
        body,
      },
    ]);
    const r = await createDaemonClient({ fetch }).getPodEnv("02", true);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.reveal_secrets).toBe(true);
    expect(calls[0].url).toContain("reveal=secrets");
  });

  it("getPodEnv rejects malformed responses (codex review tightening)", async () => {
    // Daemon returning `agent_type: 42` used to slip past the guard
    // and crash PodEnvPane when it rendered the badge. The tightened
    // isPodEnv guard now refuses the body and surfaces a parse error.
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/pod/env?pod=02",
        body: { pod_num: 2, agent_type: 42, vars: [] },
      },
    ]);
    const r = await createDaemonClient({ fetch }).getPodEnv("02");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("daemon_unhealthy");
    expect(r.error.message).toContain("malformed /api/pod/env");
  });

  it("getPodEnv accepts a body with only the required `vars` array", async () => {
    // Forward-compat: daemon may omit the optional pod_num/agent_type/
    // reveal_secrets entirely (e.g. an older daemon). Guard must still
    // accept that envelope.
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/pod/env?pod=02",
        body: { vars: [] },
      },
    ]);
    const r = await createDaemonClient({ fetch }).getPodEnv("02");
    expect(r.ok).toBe(true);
  });

  it("getPodEnv maps daemon 403 to auth_required (Operator gate)", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "GET",
        path: "/api/pod/env?pod=02&reveal=secrets",
        status: 403,
        body: { error: "plan_required", code: "auth_required" },
      },
    ]);
    const r = await createDaemonClient({ fetch }).getPodEnv("02", true);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("auth_required");
    expect(r.error.status).toBe(403);
  });
});

describe("daemon client — POSTs", () => {
  it("postLogout uses POST with empty body", async () => {
    let recordedMethod = "";
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/logout",
        body: null,
        expect: (init) => {
          recordedMethod = init?.method ?? "GET";
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postLogout();
    expect(r.ok).toBe(true);
    expect(recordedMethod).toBe("POST");
    expect(calls[0].init?.body).toBeUndefined();
  });

  it("postDaemonStart / Stop / Restart all hit correct paths", async () => {
    const { fetch, calls } = makeFakeFetch([
      { method: "POST", path: "/api/daemon/start", body: null },
      { method: "POST", path: "/api/daemon/stop", body: null },
      { method: "POST", path: "/api/daemon/restart", body: null },
    ]);
    const c = createDaemonClient({ fetch });
    expect((await c.postDaemonStart()).ok).toBe(true);
    expect((await c.postDaemonStop()).ok).toBe(true);
    expect((await c.postDaemonRestart()).ok).toBe(true);
    expect(calls.map((c) => new URL(c.url, "http://x").pathname)).toEqual([
      "/api/daemon/start",
      "/api/daemon/stop",
      "/api/daemon/restart",
    ]);
  });

  it("postConnect / postDisconnect", async () => {
    const { fetch } = makeFakeFetch([
      { method: "POST", path: "/api/connect", body: null },
      { method: "POST", path: "/api/disconnect", body: null },
    ]);
    const c = createDaemonClient({ fetch });
    expect((await c.postConnect()).ok).toBe(true);
    expect((await c.postDisconnect()).ok).toBe(true);
  });

  it("postSettingsAutostartTunnel sends {enabled: true}", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/settings/autostart-tunnel",
        body: null,
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({
      fetch,
    }).postSettingsAutostartTunnel(true);
    expect(r.ok).toBe(true);
    expect(observed).toEqual({ enabled: true });
  });

  it("postSettingsAutostartTray sends {enabled: false}", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/settings/autostart-tray",
        body: null,
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({
      fetch,
    }).postSettingsAutostartTray(false);
    expect(r.ok).toBe(true);
    expect(observed).toEqual({ enabled: false });
  });

  it("postLaunch sends {name}", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/launch",
        body: null,
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postLaunch("doctor");
    expect(r.ok).toBe(true);
    expect(observed).toEqual({ name: "doctor" });
  });

  it("postSharedFoldersPickFolder returns chosen path", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/shared-folders/pick-folder",
        body: { path: "/Users/foo/Shared" },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postSharedFoldersPickFolder();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect("path" in r.value && r.value.path).toBe("/Users/foo/Shared");
  });

  it("postSharedFoldersPickFolder surfaces user cancel", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/shared-folders/pick-folder",
        body: { cancelled: true },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postSharedFoldersPickFolder();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect("cancelled" in r.value && r.value.cancelled).toBe(true);
  });

  it("postSharedFoldersBind sends payload + returns job_id", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/shared-folders/bind",
        body: { job_id: "bind-1" },
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postSharedFoldersBind({
      local_path: "/Users/foo/Shared",
      bucket: "shared",
      pods: ["02", "04"],
      auto_sync: true,
    });
    expect(r.ok).toBe(true);
    expect(observed).toEqual({
      local_path: "/Users/foo/Shared",
      bucket: "shared",
      pods: ["02", "04"],
      auto_sync: true,
    });
  });

  it("postSharedFoldersProvisionPod sends pod+buckets and returns job_id", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/shared-folders/provision-pod",
        body: { job_id: "provision-1", pod: "02", buckets: ["shared"] },
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postSharedFoldersProvisionPod(
      {
        pod: "02",
        buckets: ["shared"],
      },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.job_id).toBe("provision-1");
    expect(observed).toEqual({ pod: "02", buckets: ["shared"] });
  });

  it("postSharingDefaults persists changed defaults", async () => {
    let observed: unknown = undefined;
    const body = {
      schema_version: 1,
      sharing_globally_enabled: true,
      default_auto_sync: false,
      default_bucket: "sebastian-shared",
      default_local_root: "/Users/foo/Tytus/Shared",
    };
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/sharing/defaults",
        body,
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postSharingDefaults({
      default_auto_sync: false,
      default_bucket: "sebastian-shared",
    });
    expect(r.ok).toBe(true);
    expect(observed).toEqual({
      default_auto_sync: false,
      default_bucket: "sebastian-shared",
    });
  });

  it("postSharedFoldersRunStreamed encodes action in query", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/shared-folders/run-streamed?action=refresh-all",
        body: { job_id: "sync-1" },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postSharedFoldersRunStreamed(
      "refresh-all",
    );
    expect(r.ok).toBe(true);
    expect(calls[0]?.url).toBe(
      "/api/shared-folders/run-streamed?action=refresh-all",
    );
  });

  it("postSharedFoldersOpen sends {local_path}", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/shared-folders/open",
        body: null,
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postSharedFoldersOpen(
      "/Users/foo/Shared",
    );
    expect(r.ok).toBe(true);
    expect(observed).toEqual({ local_path: "/Users/foo/Shared" });
  });

  it("postSharedFoldersUpdateAlias sends binding identity plus alias", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/shared-folders/update-alias",
        body: null,
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postSharedFoldersUpdateAlias({
      bucket: "shared",
      local_path: "/Users/foo/Shared",
      slug: "team-shared",
    });
    expect(r.ok).toBe(true);
    expect(observed).toEqual({
      bucket: "shared",
      local_path: "/Users/foo/Shared",
      slug: "team-shared",
    });
  });

  it("postSharedFoldersRemove sends binding identity only", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/shared-folders/remove",
        body: null,
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postSharedFoldersRemove({
      bucket: "shared",
      local_path: "/Users/foo/Shared",
    });
    expect(r.ok).toBe(true);
    expect(observed).toEqual({
      bucket: "shared",
      local_path: "/Users/foo/Shared",
    });
  });

  it("postChannelsAdd sends {pod, channel, token} in body, not URL", async () => {
    let observedBody: unknown = undefined;
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/channels/add",
        body: null,
        expect: (init) => {
          observedBody = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postChannelsAdd(
      "02",
      "telegram",
      "secret-bot-token-7777",
    );
    expect(r.ok).toBe(true);
    expect(observedBody).toEqual({
      pod: "02",
      channel: "telegram",
      token: "secret-bot-token-7777",
    });
    // Token must NEVER appear in the URL.
    expect(calls[0]?.url).toBe("/api/channels/add");
    expect(calls[0]?.url).not.toContain("secret-bot-token-7777");
  });

  it("postChannelsRemove targets /api/channels/remove?pod=NN&name=...", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/channels/remove?pod=02&name=telegram",
        body: null,
      },
    ]);
    const r = await createDaemonClient({ fetch }).postChannelsRemove(
      "02",
      "telegram",
    );
    expect(r.ok).toBe(true);
    expect(calls[0]?.url).toBe("/api/channels/remove?pod=02&name=telegram");
  });

  it("postChannelsCatalog returns stdout/stderr diagnostic body", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/channels/catalog",
        body: {
          ok: true,
          exit_code: 0,
          stdout: "telegram\\nslack\\n",
          stderr: "",
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postChannelsCatalog();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(calls[0]?.url).toBe("/api/channels/catalog");
    expect(r.value.stdout).toContain("telegram");
    expect(r.value.exit_code).toBe(0);
  });

  it("postChannelsCatalog preserves non-zero inline diagnostic body", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/channels/catalog",
        status: 500,
        body: {
          ok: false,
          exit_code: 2,
          stdout: "",
          stderr: "catalog failed",
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postChannelsCatalog();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.ok).toBe(false);
    expect(r.value.exit_code).toBe(2);
    expect(r.value.stderr).toBe("catalog failed");
  });

  it("postFilesOpenDownloads targets /api/files/open-downloads?pod=NN", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/files/open-downloads?pod=02",
        body: { ok: true, path: "/tmp/x" },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postFilesOpenDownloads("02");
    expect(r.ok).toBe(true);
    expect(calls[0]?.url).toBe("/api/files/open-downloads?pod=02");
  });

  it("postPodRefreshCreds returns job_id", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/pod/refresh-creds?pod=02",
        body: { job_id: "refresh-1", pod: "02" },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postPodRefreshCreds("02");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.job_id).toBe("refresh-1");
    expect(calls[0]?.url).toBe("/api/pod/refresh-creds?pod=02");
  });

  it("postPodRestart targets /api/pod/restart?pod=NN", async () => {
    const { fetch, calls } = makeFakeFetch([
      { method: "POST", path: "/api/pod/restart?pod=02", body: null },
    ]);
    const r = await createDaemonClient({ fetch }).postPodRestart("02");
    expect(r.ok).toBe(true);
    expect(calls[0]?.url).toBe("/api/pod/restart?pod=02");
  });

  it("postPodRunStreamed posts {action} and returns job_id", async () => {
    let observed: unknown = undefined;
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/pod/02/run-streamed",
        body: { job_id: "job-restart-1" },
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postPodRunStreamed(
      "02",
      "restart",
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.job_id).toBe("job-restart-1");
    expect(observed).toEqual({ action: "restart" });
    expect(calls[0]?.url).toBe("/api/pod/02/run-streamed");
  });

  it("postJobCancel POSTs to /api/jobs/<id>/cancel and parses body", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/jobs/job-abc/cancel",
        body: { cancelled: true, pid: 12345 },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postJobCancel("job-abc");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.cancelled).toBe(true);
    expect(r.value.pid).toBe(12345);
    expect(calls[0]?.url).toBe("/api/jobs/job-abc/cancel");
  });

  it("postJobCancel handles already-finished response", async () => {
    // Important UX path: the user can click Cancel after the SSE
    // already delivered an `exit` event. Daemon returns 200 with
    // cancelled:false; we surface that intact so the UI can pick a
    // friendlier toast.
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/jobs/job-abc/cancel",
        body: { cancelled: false, reason: "already finished" },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postJobCancel("job-abc");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.cancelled).toBe(false);
    expect(r.value.reason).toBe("already finished");
  });

  it("postPodRunStreamed surfaces 400 'unknown action' as validation", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/pod/02/run-streamed",
        status: 400,
        body: { error: "unknown action bogus" },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postPodRunStreamed(
      "02",
      "bogus",
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("validation");
  });

  it("postPodOpen targets /api/pod/open?pod=NN", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/pod/open?pod=02",
        body: null,
        // Body must be empty — pod_id travels in the query string,
        // matching the daemon's existing /api/pod/<action> contract.
        expect: (init) => {
          expect(init?.body).toBeUndefined();
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postPodOpen("02");
    expect(r.ok).toBe(true);
    expect(calls[0]?.url).toBe("/api/pod/open?pod=02");
  });

  it("postOpenExternal sends {url}", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/open-external",
        body: null,
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postOpenExternal(
      "https://example.com",
    );
    expect(r.ok).toBe(true);
    expect(observed).toEqual({ url: "https://example.com" });
  });

  it("postTest returns job_id", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/test",
        body: { job_id: "abc-123" },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postTest();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.job_id).toBe("abc-123");
  });

  it("postConfigure targets /api/configure", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/configure",
        body: { ok: true },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postConfigure();
    expect(r.ok).toBe(true);
    expect(calls[0]?.url).toBe("/api/configure");
  });

  it("postFilesMkdir sends a root-anchored file mutation", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/files/mkdir",
        body: { ok: true },
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postFilesMkdir({
      source: "tytus-home",
      path: "Projects",
      name: "Demo",
    });
    expect(r.ok).toBe(true);
    expect(observed).toEqual({
      source: "tytus-home",
      path: "Projects",
      name: "Demo",
    });
  });

  it("postFilesRename sends shared binding mutations without pod fields", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/files/rename",
        body: { ok: true },
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postFilesRename({
      source: "shared",
      binding: 0,
      path: "old.txt",
      new_name: "new.txt",
    });
    expect(r.ok).toBe(true);
    expect(observed).toEqual({
      source: "shared",
      binding: 0,
      path: "old.txt",
      new_name: "new.txt",
    });
  });

  it("postFilesDelete targets /api/files/delete", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/files/delete",
        body: { ok: true },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postFilesDelete({
      source: "tytus-home",
      path: "Inbox/stale.txt",
    });
    expect(r.ok).toBe(true);
    expect(calls[0]?.url).toBe("/api/files/delete");
  });

  it("postFilesTrash targets /api/files/trash", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/files/trash",
        body: { ok: true },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postFilesTrash({
      source: "user-documents",
      path: "Tytus/Memo/note.md",
    });
    expect(r.ok).toBe(true);
    expect(calls[0]?.url).toBe("/api/files/trash");
  });

  it("postFilesUpload sends browser-native upload payload", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/files/upload",
        body: { ok: true },
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postFilesUpload({
      source: "shared",
      binding: 1,
      path: "Inbox",
      name: "hello.txt",
      content_base64: "aGVsbG8=",
    });
    expect(r.ok).toBe(true);
    expect(observed).toEqual({
      source: "shared",
      binding: 1,
      path: "Inbox",
      name: "hello.txt",
      content_base64: "aGVsbG8=",
    });
  });

  it("postFilesCopy sends same-root copy payload", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/files/copy",
        body: { ok: true },
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postFilesCopy({
      source: "tytus-home",
      path: "Inbox/a.txt",
      destination_path: "Projects",
      new_name: "a-copy.txt",
    });
    expect(r.ok).toBe(true);
    expect(observed).toEqual({
      source: "tytus-home",
      path: "Inbox/a.txt",
      destination_path: "Projects",
      new_name: "a-copy.txt",
    });
  });

  it("postFilesMove sends same-root move payload", async () => {
    const { fetch, calls } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/files/move",
        body: { ok: true },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postFilesMove({
      source: "shared",
      binding: 0,
      path: "Inbox/a.txt",
      destination_path: "Outbox",
    });
    expect(r.ok).toBe(true);
    expect(calls[0]?.url).toBe("/api/files/move");
  });

  it("filesDownloadUrl encodes source, binding, and path", () => {
    const url = createDaemonClient({ baseUrl: "http://127.0.0.1:4242" }).filesDownloadUrl({
      source: "shared",
      binding: 2,
      path: "Reports/final report.pdf",
    });
    expect(url).toBe(
      "http://127.0.0.1:4242/api/files/download?source=shared&path=Reports%2Ffinal+report.pdf&binding=2",
    );
  });

  it("postInstall sends {agent_type} and returns job_id", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/install",
        body: { job_id: "install-1" },
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postInstall("nemoclaw");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.job_id).toBe("install-1");
    expect(observed).toEqual({ agent_type: "nemoclaw" });
  });

  it("postInstall includes pod_id when provided", async () => {
    let observed: unknown = undefined;
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/install",
        body: { job_id: "install-2" },
        expect: (init) => {
          observed = init?.body ? JSON.parse(init.body as string) : null;
        },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postInstall("hermes", "03");
    expect(r.ok).toBe(true);
    expect(observed).toEqual({ agent_type: "hermes", pod_id: "03" });
  });

  it("postInstall surfaces 400 as validation", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/install",
        status: 400,
        body: { error: "invalid agent_type" },
      },
    ]);
    const r = await createDaemonClient({ fetch }).postInstall(
      "../../etc/passwd",
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("validation");
  });
});

describe("daemon client — base URL + SSE URL", () => {
  it("uses provided baseUrl", async () => {
    let url = "";
    const { fetch } = makeFakeFetch(
      [
        {
          method: "GET",
          path: "/api/state",
          body: stateFixture,
        },
      ],
      { status: 404 },
    );
    const wrapped: typeof fetch = async (u, init) => {
      url = typeof u === "string" ? u : (u as URL).toString();
      return fetch(u, init);
    };
    const c = createDaemonClient({
      baseUrl: "http://localhost:49445",
      fetch: wrapped,
    });
    await c.getState();
    expect(url).toBe("http://localhost:49445/api/state");
  });

  it("postStoreAppsCheck sends an object body, not a pre-stringified JSON string", async () => {
    const { fetch } = makeFakeFetch([
      {
        method: "POST",
        path: "/api/apps/check",
        body: { results: [{ id: "juli3ta", installed: true }] },
        expect: (init) => {
          expect(init?.body).toBe(JSON.stringify({ app_ids: ["juli3ta"] }));
        },
      },
    ]);
    const client = createDaemonClient({ fetch });
    const r = await client.postStoreAppsCheck(["juli3ta"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.results[0]).toEqual({ id: "juli3ta", installed: true });
  });

  it("jobStreamUrl encodes job id", () => {
    const c = createDaemonClient({ baseUrl: "http://localhost:49445" });
    expect(c.jobStreamUrl("abc/123")).toBe(
      "http://localhost:49445/api/jobs/abc%2F123/stream",
    );
  });
});
