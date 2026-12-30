// ZenAgentic Mission Control — lightweight browser app (no framework, no build step).

const viewRoot = document.getElementById("viewRoot");
const viewTitle = document.getElementById("viewTitle");
const viewSubtitle = document.getElementById("viewSubtitle");
const sidebar = document.getElementById("sidebar");
const overlay = document.getElementById("overlay");
const menuBtn = document.getElementById("menuBtn");
const globalProviderBadge = document.getElementById("globalProviderBadge");
const sidebarProvider = document.getElementById("sidebarProvider");
const sidebarStatusDot = document.getElementById("sidebarStatusDot");
const inboxBadge = document.getElementById("inboxBadge");
const toastRoot = document.getElementById("toastRoot");

const STATUS_LABELS = {
  connected: "Connected",
  authenticated: "Authenticated",
  "inference-ready": "Inference ready",
  disconnected: "Disconnected",
  error: "Error",
  unconfigured: "Not configured",
  checking: "Checking…",
};

const VIEW_META = {
  dashboard: { title: "Overview", subtitle: "What's ready, what's running, and what to do next" },
  chat: { title: "Chat", subtitle: "Talk to your configured model provider" },
  coding: { title: "Coding Agent", subtitle: "Run real coding tasks through OpenCode" },
  projects: { title: "Projects", subtitle: "Projects, delegated tasks and execution history" },
  agents: { title: "Agents", subtitle: "Agent profiles, models, tools, memory and budgets" },
  models: { title: "Models", subtitle: "Providers, model profiles, capabilities, pricing and runtimes" },
  memory: { title: "Memory", subtitle: "Saved notes and project knowledge" },
  integrations: { title: "Integrations", subtitle: "MCP, OpenCode, plugins, local services and remote APIs" },
  devices: { title: "Devices & Remote Execution", subtitle: "Remote workers, private-network endpoints, task placement and recovery" },
  inbox: { title: "Inbox", subtitle: "Task events, errors, approvals and system notices" },
  calendar: { title: "Calendar", subtitle: "Task activity timeline (external calendar integrations planned)" },
  settings: { title: "Settings", subtitle: "Registries, budgets, storage, backup and usage" },
};

const TRANSITION_ACTIONS = {
  PENDING: [
    { to: "ACTIVE", label: "Start", cls: "primary" },
    { to: "FAILED", label: "Mark failed", cls: "danger" },
  ],
  ACTIVE: [
    { to: "REVIEW", label: "Submit for review", cls: "primary" },
    { to: "PENDING", label: "Back to pending", cls: "" },
    { to: "FAILED", label: "Mark failed", cls: "danger" },
  ],
  REVIEW: [
    { to: "COMPLETED", label: "Approve & complete", cls: "primary" },
    { to: "ACTIVE", label: "Back to active", cls: "" },
    { to: "FAILED", label: "Mark failed", cls: "danger" },
  ],
  COMPLETED: [{ to: "ACTIVE", label: "Reopen", cls: "" }],
  FAILED: [{ to: "PENDING", label: "Back to pending", cls: "" }],
};

const AGENT_ROLES = ["planner", "builder", "researcher", "reviewer"];
const AGENT_ROLE_HINTS = {
  planner: "Helps break down goals, propose approaches, and shape project tasks. Does not execute tasks autonomously.",
  builder: "Writes and edits code or artifacts when assigned to an executable project task.",
  researcher: "Gathers information, summarizes context, and checks references within its allowed memory scope.",
  reviewer: "Checks task output and can be selected for explicit task-level review when a verification policy is enabled.",
};
const TASK_STATUSES = ["PENDING", "ACTIVE", "REVIEW", "COMPLETED", "FAILED"];
const INBOX_LABELS = {
  task_completed: "Task completed",
  task_failed: "Task failed",
  error: "Error",
  approval: "Approval",
  system: "System",
};

const state = {
  view: "dashboard",
  providers: [],
  defaultProvider: null,
  selectedProviderId: loadSetting("zenagentic.providerId", null),
  category: loadSetting("zenagentic.category", "local"),
  providerStatuses: {},
  dashboard: null,
  projects: [],
  agents: [],
  tasks: [],
  playbooks: [],
  playbooksConfigured: false,
  memories: [],
  inbox: { notifications: [], unreadCount: 0 },
  usage: null,
  errors: null,
  health: null,
  registry: null,
  registryModels: [],
  runtimes: [],
  modelChecks: {},
  discovered: {},
  discoveredSearch: "",
  opencodeDiscovered: null,
  routingPreview: null,
  routingRecommendation: null,
  settingsAdvancedOpen: false,
  agentsAdvancedOpen: false,
  overviewDetailsOpen: false,
  integrationFilter: "all",
  integrationSearch: "",
  relationships: null,
  calendarIntegrations: [],
  devices: { workers: [], remoteTasks: [], counts: {}, newWorkerToken: null, tokenRevealed: false, taskDetails: {}, providers: [] },
  graphFilter: "all",
  graphSelected: null,
  taskDetails: {},
  taskProposals: {},
  taskMcpSelections: [],
  editing: { projectId: null, agentId: null, memoryId: null },
  taskFilters: { projectId: "", status: "" },
  memoryFilters: { q: "", tag: "", projectId: "" },
  renderToken: 0,
  chat: {
    initialized: false,
    conversations: [],
    activeConversationId: null,
    history: [],
    messages: [],
    busy: false,
    testing: false,
    checkToken: 0,
    registryModelId: "",
    projects: [],
    memories: [],
    memoryProjectId: "",
    selectedMemoryIds: [],
    localOnly: false,
    privacyRestricted: false,
    attachment: null,
    detailsOpen: false,
    optionsOpen: false,
  },
  coding: {
    status: null,
    workspaces: [],
    defaultDirectory: "",
    workspaceDirectory: "",
    options: { directory: "", models: [], agents: [], defaultModel: null },
    sessions: [],
    activeSessionId: null,
    detail: null,
    detailError: null,
    modelKey: "",
    agent: "build",
    busy: false,
    loadingDetail: false,
    pollTimer: null,
    gitStatus: null,
    gitDiff: null,
    gitDiffMode: "working",
    reviewBusy: null,
    reviewerCheck: null,
  },
};

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[c]);
}

function loadSetting(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : raw;
  } catch {
    return fallback;
  }
}

function saveSetting(key, value) {
  try {
    if (value === null || value === undefined) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(value));
  } catch {
    /* storage unavailable: ignore */
  }
}

function getAuthToken() {
  try {
    return (
      window.sessionStorage.getItem("zenagentic.authToken") ||
      window.localStorage.getItem("zenagentic.authToken") ||
      ""
    );
  } catch {
    return "";
  }
}

function setAuthToken(token) {
  try {
    if (token) window.sessionStorage.setItem("zenagentic.authToken", token);
    else window.sessionStorage.removeItem("zenagentic.authToken");
  } catch {
    /* storage unavailable */
  }
}

function authHeaders() {
  const token = getAuthToken();
  return token ? { authorization: `Bearer ${token}` } : {};
}

/**
 * Fetch with optional bearer token (when ZenAgentic was started with
 * ZENAGENTIC_AUTH_TOKEN). Prompts once for the token on HTTP 401.
 */
async function authFetch(path, init = {}) {
  const doFetch = () =>
    fetch(path, {
      ...init,
      headers: { ...authHeaders(), ...(init.headers || {}) },
    });
  let res = await doFetch();
  if (res.status === 401) {
    const entered = window.prompt("ZenAgentic authentication token (leave blank to cancel):");
    if (entered !== null && entered.trim() !== "") {
      setAuthToken(entered.trim());
      res = await doFetch();
    }
  }
  return res;
}

async function api(path, options = {}) {
  const init = { method: options.method || "GET", headers: {} };
  if (options.body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  const res = await authFetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function toast(message, kind = "") {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = message;
  toastRoot.appendChild(el);
  window.setTimeout(() => el.remove(), 3800);
}

function formatDate(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatTokens(n) {
  return Number(n || 0).toLocaleString();
}

function formatObjectSummary(value, emptyLabel = "none") {
  if (Array.isArray(value)) {
    return value.length > 0 ? value.map((v) => String(v)).join(", ") : emptyLabel;
  }
  if (!value || typeof value !== "object") return emptyLabel;
  const entries = Object.entries(value).filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (entries.length === 0) return emptyLabel;
  return entries
    .map(([k, v]) => `${k}: ${v === true ? "yes" : v === false ? "no" : typeof v === "object" ? `${Object.keys(v).length} field(s)` : String(v)}`)
    .join(", ");
}

function formatCapabilityMap(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const entries = Object.entries(value);
  if (entries.length === 0) return "";
  return entries
    .map(([k, v]) => `${k}: ${v === true ? "yes" : v === false ? "no" : String(v)}`)
    .join(", ");
}

function capabilitySpanHtml(label, value) {
  const summary = formatCapabilityMap(value);
  return summary ? `<span>${esc(label)}: ${esc(summary)}</span>` : "";
}

function remoteTaskCountsSummary(counts) {
  const c = counts || {};
  const num = (key) => Number(c[key] || 0);
  const total = Object.values(c).reduce((sum, v) => sum + (Number.isFinite(Number(v)) ? Number(v) : 0), 0);
  if (total === 0) return "No remote tasks yet";
  const parts = [];
  if (num("queued") > 0) parts.push(`${num("queued")} queued`);
  const running = num("leased") + num("running");
  if (running > 0) parts.push(`${running} running`);
  if (num("uncertain") > 0) parts.push(`${num("uncertain")} uncertain`);
  if (num("completed") > 0) parts.push(`${num("completed")} completed`);
  const failed = num("failed") + num("cancelled") + num("timed_out");
  if (failed > 0) parts.push(`${failed} failed/cancelled`);
  return parts.length > 0 ? parts.join(" · ") : `${total} remote task(s)`;
}

function formatCost(usage) {
  if (!usage || usage.requests === 0) return "No usage yet";
  const value =
    usage.totalCostUsd !== null && usage.totalCostUsd !== undefined
      ? usage.totalCostUsd
      : usage.estimatedCostUsd;
  if (value === null || value === undefined) {
    return usage.unknownCostRequests > 0 ? "Unknown (no pricing)" : "Pricing not configured";
  }
  return `$${Number(value).toFixed(4)}`;
}

function readTags(value) {
  return String(value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function closeSidebar() {
  sidebar.classList.remove("open");
  overlay.hidden = true;
}

function openSidebar() {
  sidebar.classList.add("open");
  overlay.hidden = false;
}

// ---------------------------------------------------------------------------
// Provider selection + live status
// ---------------------------------------------------------------------------

function getProvider(id) {
  return state.providers.find((p) => p.id === id) || null;
}

function selectedProvider() {
  return getProvider(state.selectedProviderId) || state.providers[0] || null;
}

function providerCategory(provider) {
  if (!provider) return "local";
  return provider.category || (provider.requiresApiKey ? "cloud" : "local");
}

function statusLabel(status) {
  return STATUS_LABELS[status] || "Not checked";
}

function statusDotClass(status) {
  if (!status) return "muted";
  if (status === "connected" || status === "authenticated" || status === "inference-ready") return "ok";
  if (status === "disconnected") return "warn";
  if (status === "error") return "danger";
  if (status === "checking") return "checking";
  return "muted";
}

function applyProviders(providers, defaultProvider) {
  state.providers = providers || [];
  state.defaultProvider = defaultProvider || null;
  if (!getProvider(state.selectedProviderId)) {
    const fallback = getProvider(state.defaultProvider) || state.providers[0] || null;
    state.selectedProviderId = fallback ? fallback.id : null;
    saveSetting("zenagentic.providerId", state.selectedProviderId);
  }
  const selected = selectedProvider();
  if (selected) {
    state.category = providerCategory(selected);
    saveSetting("zenagentic.category", state.category);
  }
  updateGlobalProviderBadge();
  updateSidebarStatus();
}

async function loadProviders() {
  const data = await api("/api/providers");
  applyProviders(data.providers, data.defaultProvider);
}

function setSelectedProvider(id) {
  const provider = getProvider(id);
  if (!provider) return;
  state.selectedProviderId = id;
  state.category = providerCategory(provider);
  saveSetting("zenagentic.providerId", id);
  saveSetting("zenagentic.category", state.category);
  updateGlobalProviderBadge();
  updateSidebarStatus();
}

function updateGlobalProviderBadge() {
  const provider = selectedProvider();
  if (!provider) {
    globalProviderBadge.textContent = "No provider configured";
    return;
  }
  const status = activeChatStatusFor(provider);
  const label = status ? statusLabel(status.status) : "Not checked";
  const registryModel = state.view === "chat" ? selectedChatRegistryModel() : null;
  const modelLabel = registryModel ? ` / ${registryModel.modelId}` : "";
  globalProviderBadge.innerHTML = `<span class="dot ${statusDotClass(status?.status)}"></span><span class="pill-text">${esc(provider.label)}${esc(modelLabel)} · ${esc(label)}</span>`;
}

function updateSidebarStatus() {
  const provider = selectedProvider();
  if (!provider) {
    sidebarProvider.textContent = "No provider";
    sidebarStatusDot.className = "dot muted";
    return;
  }
  const status = activeChatStatusFor(provider);
  const registryModel = state.view === "chat" ? selectedChatRegistryModel() : null;
  sidebarProvider.textContent = `${provider.label}${registryModel ? ` / ${registryModel.modelId}` : ""} · ${status ? statusLabel(status.status) : "Not checked"}`;
  sidebarStatusDot.className = `dot ${statusDotClass(status?.status)}`;
}

function setInboxBadge(count) {
  const n = Number(count || 0);
  inboxBadge.textContent = String(n);
  inboxBadge.hidden = n <= 0;
}

async function refreshInboxBadge() {
  try {
    const data = await api("/api/inbox");
    state.inbox = data;
    setInboxBadge(data.unreadCount);
  } catch {
    /* non-fatal */
  }
}

async function checkProvider(id) {
  if (!getProvider(id)) return;
  state.providerStatuses[id] = {
    id,
    status: "checking",
    connected: false,
    authenticated: false,
    modelAvailable: null,
    inferenceReady: false,
    message: "Testing connection…",
  };
  updateGlobalProviderBadge();
  updateSidebarStatus();
  try {
    const data = await api(`/api/providers/${encodeURIComponent(id)}/test`, {
      method: "POST",
    });
    state.providerStatuses[id] = data;
  } catch (err) {
    state.providerStatuses[id] = {
      id,
      status: "error",
      connected: false,
      authenticated: false,
      modelAvailable: null,
      inferenceReady: false,
      message: `Could not reach the ZenAgentic server: ${err.message}`,
    };
  }
  updateGlobalProviderBadge();
  updateSidebarStatus();
}

async function checkAllProviders() {
  for (const p of state.providers) {
    state.providerStatuses[p.id] = {
      id: p.id,
      status: "checking",
      connected: false,
      authenticated: false,
      modelAvailable: null,
      inferenceReady: false,
      message: "Testing connection…",
    };
  }
  updateGlobalProviderBadge();
  updateSidebarStatus();
  try {
    const data = await api("/api/providers/status", { method: "POST" });
    for (const status of data.statuses || []) {
      state.providerStatuses[status.id] = status;
    }
  } catch (err) {
    for (const p of state.providers) {
      state.providerStatuses[p.id] = {
        id: p.id,
        status: "error",
        connected: false,
        authenticated: false,
        modelAvailable: null,
        inferenceReady: false,
        message: `Could not reach the ZenAgentic server: ${err.message}`,
      };
    }
  }
  updateGlobalProviderBadge();
  updateSidebarStatus();
}

// ---------------------------------------------------------------------------
// Shared HTML fragments
// ---------------------------------------------------------------------------

function checksHtml(status, provider) {
  if (!status) {
    return `
      <li>Network: not checked</li>
      <li>Credentials: not checked</li>
      <li>Model available: not checked</li>
      <li>Inference: not tested</li>`;
  }
  const conn =
    status.connected
      ? `<li class="yes">Network: reachable</li>`
      : status.status === "disconnected"
        ? `<li class="no">Network: not reachable</li>`
        : `<li>Network: not checked</li>`;
  let auth;
  if (status.status === "unconfigured") auth = `<li>Credentials: not configured</li>`;
  else if (!status.connected) auth = `<li>Credentials: not checked</li>`;
  else if (status.authenticated)
    auth = `<li class="yes">Credentials: accepted${provider && !provider.requiresApiKey ? " (not required)" : ""}</li>`;
  else auth = `<li class="no">Credentials: rejected</li>`;
  const modelName = provider ? provider.model : "configured model";
  const model =
    status.modelAvailable === true
      ? `<li class="yes">Model available: ${esc(modelName)} found</li>`
      : status.modelAvailable === false
        ? `<li class="no">Model available: ${esc(modelName)} not found</li>`
        : `<li>Model available: not checked</li>`;
  let inference;
  if (status.inferenceReady) inference = `<li class="yes">Inference: verified</li>`;
  else if ((status.message || "").startsWith("Inference test failed"))
    inference = `<li class="no">Inference: failed</li>`;
  else inference = `<li>Inference: not tested</li>`;
  return conn + auth + model + inference;
}

function providerPanelHtml() {
  if (state.providers.length === 0) {
    return `<div class="empty-state"><strong>No providers configured</strong>Check .env and restart ZenAgentic.</div>`;
  }
  const category = state.category;
  const list = state.providers.filter((p) => providerCategory(p) === category);
  const selected = selectedProvider();
  const current = selected && providerCategory(selected) === category ? selected : list[0] || null;
  const currentStatus = current ? state.providerStatuses[current.id] : null;
  const options = list
    .map((p) => {
      const st = state.providerStatuses[p.id];
      const isSelected = current && p.id === current.id;
      return `
        <button type="button" class="provider-option ${isSelected ? "selected" : ""}" data-provider="${esc(p.id)}">
          <span class="provider-name">
            <span class="dot ${statusDotClass(st?.status)}"></span>
            ${esc(p.label)}${p.enabled === false ? " (disabled)" : ""}
          </span>
          <span class="provider-model">Model: ${esc(p.model)}</span>
          <span class="provider-url">${esc(p.baseUrl)}</span>
          <span class="provider-model">${p.requiresApiKey ? (p.hasApiKey ? "API key provided" : `API key missing (${esc(p.apiKeyEnv)})`) : "No API key needed"} · ${esc(st ? statusLabel(st.status) : "Not checked")}</span>
        </button>`;
    })
    .join("");
  const detail = currentStatus
    ? `<p class="provider-detail ${esc(currentStatus.status)}">${esc(currentStatus.message || statusLabel(currentStatus.status))}</p>`
    : `<p class="provider-detail">Status not checked yet.</p>`;
  return `
    <div class="provider-switch">
      <div class="row spread">
        <div class="segmented" role="group" aria-label="Model source">
          <button type="button" class="${category === "local" ? "active" : ""}" data-category="local">Local</button>
          <button type="button" class="${category === "cloud" ? "active" : ""}" data-category="cloud">Cloud</button>
        </div>
        <button id="recheckAllBtn" type="button" class="btn sm">Recheck all</button>
      </div>
      <p class="hint">${
        category === "local"
          ? "Local models run on your own machine or local network through an OpenAI-compatible server (no API cost)."
          : "Cloud providers run on a hosted API and require an API key in .env. Selecting one never implies it is reachable."
      }</p>
      <div class="provider-list">${options || `<div class="empty-state">No providers in this category.</div>`}</div>
      ${detail}
      <p class="hint">Connection checks verify reachability, credentials and that the configured model is listed. No tokens are spent by this check.</p>
    </div>`;
}

function bindProviderPanelEvents() {
  const panel = document.getElementById("providerPanel");
  if (!panel) return;
  panel.querySelectorAll("[data-category]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectCategory(btn.getAttribute("data-category"));
    });
  });
  panel.querySelectorAll("[data-provider]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setSelectedProvider(btn.getAttribute("data-provider"));
      if (state.view === "dashboard") renderDashboard();
      else if (state.view === "chat") updateChatConnectionDom();
    });
  });
  const recheck = document.getElementById("recheckAllBtn");
  if (recheck) {
    recheck.addEventListener("click", async () => {
      recheck.disabled = true;
      await checkAllProviders();
      if (state.view === "dashboard") renderDashboard();
    });
  }
}

function selectCategory(category) {
  state.category = category;
  saveSetting("zenagentic.category", category);
  const list = state.providers.filter((p) => providerCategory(p) === category);
  const current = selectedProvider();
  if (!current || providerCategory(current) !== category) {
    const preferred = list.find((p) => p.hasApiKey) || list[0];
    if (preferred) setSelectedProvider(preferred.id);
  }
  if (state.view === "dashboard") renderDashboard();
  else if (state.view === "chat") {
    const sel = document.getElementById("provider");
    if (sel) sel.value = state.selectedProviderId;
    updateChatConnectionDom();
  }
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

function updateNav() {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    const active = btn.getAttribute("data-view") === state.view;
    btn.classList.toggle("active", active);
    if (active) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
  const meta = VIEW_META[state.view] || VIEW_META.dashboard;
  viewTitle.textContent = meta.title;
  viewSubtitle.textContent = meta.subtitle;
}

function showLoading(label = "Loading…") {
  viewRoot.innerHTML = `<div class="card"><p class="muted">${esc(label)}</p></div>`;
}

function viewFromHash() {
  const raw = String(window.location.hash || "").replace(/^#\/?/, "").split(/[?/]/)[0];
  return raw && VIEW_META[raw] ? raw : null;
}

function pushViewHash(view) {
  const target = `#${view}`;
  if (window.location.hash === target) return;
  try {
    window.history.pushState(null, "", target);
  } catch {
    /* history unavailable (e.g. restricted contexts): navigation still works in-memory */
  }
}

function onHashNavigation() {
  const view = viewFromHash() || "dashboard";
  if (view !== state.view) void navigate(view, { push: false });
}

async function navigate(view, options = {}) {
  if (!VIEW_META[view]) view = "dashboard";
  stopCodingPolling();
  stopTaskPolling();
  state.view = view;
  if (options.push !== false) pushViewHash(view);
  closeSidebar();
  updateNav();
  const token = ++state.renderToken;
  showLoading();
  try {
    await loadViewData(view);
    if (token !== state.renderToken) return;
    renderView(view);
  } catch (err) {
    if (token !== state.renderToken) return;
    viewRoot.innerHTML = `<div class="card"><div class="notice">Could not load ${esc(view)}: ${esc(err.message)}</div></div>`;
  }
}

async function reloadCurrentView() {
  const view = state.view;
  await loadViewData(view);
  if (state.view === view) renderView(view);
}

async function loadViewData(view) {
  if (view === "dashboard") {
    const [dash, relationships] = await Promise.all([
      api("/api/dashboard"),
      api("/api/relationships"),
    ]);
    state.dashboard = dash;
    state.relationships = relationships;
    state.registry = {
      providers: dash.providers || [],
      models: dash.models || [],
      runtimes: dash.runtimes || [],
      tools: dash.tools || [],
      verificationPolicies: dash.verificationPolicies || [],
      routingRules: dash.routingRules || [],
      orchestration: dash.orchestration,
      integrations: dash.integrations || [],
    };
    applyProviders(dash.providers, dash.defaultProvider);
    await checkAllProviders();
    setInboxBadge(dash.counts.unreadInbox);
  } else if (view === "chat") {
    await loadProviders();
    const [data, modelsData, projectsData, memoriesData] = await Promise.all([
      api("/api/conversations"),
      api("/api/models"),
      api("/api/projects"),
      api("/api/memories"),
    ]);
    state.registryModels = modelsData.models || [];
    state.chat.conversations = data.conversations || [];
    state.chat.projects = projectsData.projects || [];
    state.chat.memories = memoriesData.memories || [];
    if (
      state.chat.memoryProjectId &&
      !state.chat.projects.some((p) => p.id === state.chat.memoryProjectId)
    ) {
      state.chat.memoryProjectId = "";
    }
    state.chat.selectedMemoryIds = state.chat.selectedMemoryIds.filter((id) =>
      state.chat.memories.some((m) => m.id === id),
    );
    if (!state.chat.initialized) {
      state.chat.initialized = true;
      if (state.chat.conversations.length > 0) {
        await fetchConversation(state.chat.conversations[0].id);
      }
    }
  } else if (view === "coding") {
    await loadCodingViewData();
  } else if (view === "projects") {
    await loadProviders();
    const [p, t, a, pb] = await Promise.all([
      api("/api/projects"),
      api("/api/tasks"),
      api("/api/agents"),
      api("/api/playbooks"),
    ]);
    state.projects = p.projects || [];
    state.tasks = t.tasks || [];
    state.agents = a.agents || [];
    state.playbooks = pb.playbooks || [];
    state.playbooksConfigured = Boolean(pb.configured);
  } else if (view === "agents") {
    await loadProviders();
    const [data, modelsData, registry] = await Promise.all([
      api("/api/agents"),
      api("/api/models"),
      api("/api/registry"),
    ]);
    state.agents = data.agents || [];
    state.registryModels = modelsData.models || [];
    state.registry = registry;
    state.runtimes = registry.runtimes || [];
  } else if (view === "models") {
    await loadProviders();
    state.registry = await api("/api/registry");
    state.registryModels = state.registry.models || [];
    state.runtimes = state.registry.runtimes || [];
  } else if (view === "integrations") {
    await loadProviders();
    const [registry, relationships] = await Promise.all([
      api("/api/registry"),
      api("/api/relationships"),
    ]);
    state.registry = registry;
    state.relationships = relationships;
  } else if (view === "memory") {
    await loadProviders();
    const p = await api("/api/projects");
    state.projects = p.projects || [];
    const params = new URLSearchParams();
    if (state.memoryFilters.q) params.set("q", state.memoryFilters.q);
    if (state.memoryFilters.tag) params.set("tag", state.memoryFilters.tag);
    if (state.memoryFilters.projectId) params.set("projectId", state.memoryFilters.projectId);
    const data = await api(`/api/memories${params.toString() ? `?${params}` : ""}`);
    state.memories = data.memories || [];
  } else if (view === "calendar") {
    const [t, p, integrations] = await Promise.all([
      api("/api/tasks"),
      api("/api/projects"),
      api("/api/integrations"),
    ]);
    state.tasks = t.tasks || [];
    state.projects = p.projects || [];
    state.calendarIntegrations = (integrations.integrations || []).filter((i) =>
      String(i.kind).includes("calendar") || (i.capabilities || []).includes("calendar"),
    );
  } else if (view === "devices") {
    const [workersData, tasksData, providersData, projectTasks] = await Promise.all([
      api("/api/workers"),
      api("/api/remote-tasks"),
      api("/api/providers"),
      api("/api/tasks"),
    ]);
    state.devices.workers = workersData.workers || [];
    state.devices.remoteTasks = tasksData.tasks || [];
    state.devices.counts = workersData.remoteTaskCounts || tasksData.counts || {};
    state.devices.providers = providersData.providers || [];
    state.tasks = projectTasks.tasks || [];
  } else if (view === "inbox") {
    const data = await api("/api/inbox");
    state.inbox = data;
    setInboxBadge(data.unreadCount);
  } else if (view === "settings") {
    await loadProviders();
    const [usage, health, errors, registry, agentsData, relationships] = await Promise.all([
      api("/api/usage"),
      api("/api/health"),
      api("/api/errors"),
      api("/api/registry"),
      api("/api/agents"),
      api("/api/relationships"),
    ]);
    state.usage = usage;
    state.health = health;
    state.errors = errors;
    state.registry = registry;
    state.agents = agentsData.agents || [];
    state.relationships = relationships;
  }
}

function renderView(view) {
  if (view === "dashboard") renderDashboard();
  else if (view === "chat") renderChat();
  else if (view === "coding") renderCoding();
  else if (view === "projects") renderProjects();
  else if (view === "agents") renderAgents();
  else if (view === "models") renderModelsView();
  else if (view === "memory") renderMemory();
  else if (view === "integrations") renderIntegrationsView();
  else if (view === "devices") renderDevices();
  else if (view === "inbox") renderInbox();
  else if (view === "calendar") renderCalendarView();
  else if (view === "settings") renderSettings();
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

function renderDashboard() {
  const dash = state.dashboard;
  if (!dash) {
    viewRoot.innerHTML = `<div class="card"><p class="muted">No dashboard data.</p></div>`;
    return;
  }
  const c = dash.counts;
  const usage = dash.usage || {
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: null,
    reportedCostUsd: null,
    totalCostUsd: null,
    unknownCostRequests: 0,
    byModel: [],
    pricingModels: [],
  };
  const recentConversations = dash.recentConversations || [];
  const recentTasks = dash.recentTasks || [];
  const activeTasks = dash.activeTasks || [];
  const failedTasks = dash.failedTasks || [];
  const projects = dash.projects || [];
  const recentErrors = dash.recentErrors || [];
  const agents = dash.agents || [];
  const models = dash.models || [];
  const integrations = dash.integrations || [];
  const verificationPolicies = dash.verificationPolicies || [];
  const codingSessions = dash.codingSessions || [];
  const activeCodingSessions = codingSessions.filter((s) =>
    ["starting", "running", "waiting_approval"].includes(s.status),
  );
  const recentInbox = dash.recentInbox || [];
  const activeByAgent = new Map();
  for (const t of activeTasks) {
    if (t.agentId) activeByAgent.set(t.agentId, (activeByAgent.get(t.agentId) || 0) + 1);
  }
  const opencodeIntegration = integrations.find((i) => i.id === "opencode") || null;
  const costText = usage.requests === 0 ? "—" : formatCost(usage);
  const costValueClass = costText.length > 10 ? "stat-value compact" : "stat-value";

  // Overview readiness (real recorded state only; Chat and OpenCode are separate).
  const chatProvider = selectedProvider();
  const chatRegistryModel = selectedChatRegistryModel();
  const chatStatus = chatProvider
    ? state.providerStatuses[providerStatusKey(chatProvider.id, chatRegistryModel?.id)] ||
      state.providerStatuses[chatProvider.id] ||
      null
    : null;
  const chatReady = Boolean(
    chatStatus && ["connected", "authenticated", "inference-ready"].includes(chatStatus.status),
  );
  const chatModelLabel = chatRegistryModel
    ? chatRegistryModel.modelId
    : chatProvider
      ? chatProvider.model
      : null;
  // executionStatus "available" only means the adapter is supported+enabled;
  // "Ready" also requires a passed live check (lastState), never unchecked.
  const codingReady = Boolean(opencodeIntegration && opencodeIntegration.enabled && opencodeIntegration.executionStatus === "available" && opencodeIntegration.lastState === "available");
  const codingUnchecked = Boolean(opencodeIntegration && opencodeIntegration.enabled && !codingReady && opencodeIntegration.executionStatus === "available");
  const codingDisabled = Boolean(opencodeIntegration && opencodeIntegration.enabled === false);
  const waitingSessions = codingSessions.filter((s) => s.status === "waiting_approval");
  const runningSessions = codingSessions.filter((s) => s.status === "starting" || s.status === "running");
  const unknownSessions = codingSessions.filter((s) => s.status === "unknown");
  const pendingApprovals = Number(dash.pendingApprovals || 0);
  const primaryAction =
    waitingSessions.length > 0
      ? { label: "Review waiting approvals", view: "coding" }
      : pendingApprovals > 0
        ? { label: "Review pending approvals", view: "inbox" }
        : { label: "Open Chat", view: "chat" };
  const secondaryAction =
    primaryAction.view === "coding"
      ? { label: "Open Chat", view: "chat" }
      : codingReady
        ? { label: "Start a coding task", view: "coding" }
        : { label: opencodeIntegration ? "Check coding connection" : "Set up coding", view: "integrations" };
  const glanceTiles = [];
  if (activeTasks.length > 0) {
    glanceTiles.push({ label: "Tasks running", value: formatTokens(activeTasks.length), hint: "In Projects" });
  }
  if (waitingSessions.length > 0 || pendingApprovals > 0) {
    glanceTiles.push({
      label: "Waiting for you",
      value: formatTokens(waitingSessions.length + pendingApprovals),
      hint: `${waitingSessions.length} coding approval(s) · ${pendingApprovals} inbox approval(s)`,
    });
  }
  if (usage.requests > 0) {
    glanceTiles.push({
      label: "Recorded requests",
      value: formatTokens(usage.requests),
      hint: usage.unknownCostRequests > 0 ? `${usage.unknownCostRequests} with unknown cost` : costText === "—" ? "No pricing configured" : `Cost ${costText}`,
    });
  }
  if (c.unreadInbox > 0) {
    glanceTiles.push({ label: "Unread inbox", value: formatTokens(c.unreadInbox), hint: "Events and alerts" });
  }

  viewRoot.innerHTML = `
    <div class="hero">
      <div>
        <h2>Overview</h2>
        <p>What's ready, what's running, and what needs you — in plain language.</p>
      </div>
      <div class="row">
        <button type="button" class="btn primary" data-goto="${esc(primaryAction.view)}">${esc(primaryAction.label)}</button>
        <button type="button" class="btn" data-goto="${esc(secondaryAction.view)}">${esc(secondaryAction.label)}</button>
        <button type="button" class="btn" data-goto="projects">New project task</button>
      </div>
    </div>

    <div class="grid overview-ready-grid section">
      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Chat</h3>
          <span class="chip ${chatReady ? "COMPLETED" : chatStatus && chatStatus.status === "checking" ? "REVIEW" : "FAILED"}">${chatReady ? "Ready" : chatStatus ? esc(statusLabel(chatStatus.status)) : "Not checked"}</span>
        </div>
        ${
          !chatProvider
            ? `<p class="readiness-line"><strong>No chat provider is configured.</strong></p>
               <p class="readiness-next">Add or connect a provider in Models, then come back here. No message can be sent until one is connected.</p>
               <button type="button" class="btn sm primary" data-goto="models">Set up a provider</button>`
            : chatReady
              ? `<p class="readiness-line">Ready — your messages will go to <strong>${esc(chatProvider.label)}</strong>${chatModelLabel ? ` · ${esc(chatModelLabel)}` : ""}.</p>
                 <p class="readiness-next">${chatStatus && chatStatus.message ? esc(chatStatus.message) : "Connection checked just now."} You can pick a different registry model inside Chat.</p>
                 <button type="button" class="btn sm primary" data-goto="chat">Open Chat</button>`
              : chatStatus && chatStatus.status === "checking"
                ? `<p class="readiness-line"><strong>Checking ${esc(chatProvider.label)}…</strong></p>
                   <p class="readiness-next">Wait a moment, or open Chat to see the connection checklist.</p>
                   <button type="button" class="btn sm primary" data-goto="chat">Open Chat</button>`
                : `<p class="readiness-line"><strong>${esc(chatProvider.label)} is not reachable right now</strong> (${esc(chatStatus ? statusLabel(chatStatus.status) : "not checked")}).</p>
                   <p class="readiness-next">${chatStatus && chatStatus.message ? `${esc(chatStatus.message)} ` : ""}${chatStatus && chatStatus.status === "unconfigured" ? "Connect a provider or add its API key, then recheck." : "Start the local model server, or switch to a connected provider in Models."}</p>
                   <div class="row">
                     <button type="button" class="btn sm primary" data-goto="chat">Check in Chat</button>
                     <button type="button" class="btn sm" data-goto="models">Manage models</button>
                   </div>`
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Coding runtime (OpenCode)</h3>
          <span class="chip ${codingReady ? "COMPLETED" : codingDisabled ? "FAILED" : "REVIEW"}">${codingReady ? "Ready" : codingDisabled ? "Turned off" : codingUnchecked ? "Enabled — not checked" : opencodeIntegration ? "Unavailable" : "Not set up"}</span>
        </div>
        ${
          !opencodeIntegration
            ? `<p class="readiness-line"><strong>No coding runtime is registered yet.</strong></p>
               <p class="readiness-next">Add OpenCode in Integrations to run coding tasks. Chat providers above are separate and unaffected.</p>
               <button type="button" class="btn sm primary" data-goto="integrations">Set up in Integrations</button>`
            : codingDisabled
              ? `<p class="readiness-line"><strong>OpenCode is turned off.</strong></p>
                 <p class="readiness-next">Coding tasks are blocked while the integration is disabled. Turn it back on in Integrations.</p>
                 <button type="button" class="btn sm primary" data-goto="integrations">Open Integrations</button>`
              : codingReady
                ? `<p class="readiness-line"><strong>Ready for coding tasks.</strong></p>
                   <p class="readiness-next">${esc(opencodeIntegration.executionMessage || "OpenCode is enabled.")}</p>
                   <button type="button" class="btn sm primary" data-goto="coding">Start a coding task</button>`
                : codingUnchecked
                  ? `<p class="readiness-line"><strong>OpenCode is enabled but its connection has not been checked.</strong></p>
                   <p class="readiness-next">Run Test in Integrations to check the live OpenCode service before starting a coding task.</p>
                   <button type="button" class="btn sm primary" data-goto="integrations">Check in Integrations</button>`
                : `<p class="readiness-line"><strong>OpenCode is enabled but not currently available.</strong></p>
                   <p class="readiness-next">${esc(opencodeIntegration.executionMessage || "Test the connection in Integrations.")}</p>
                   <button type="button" class="btn sm primary" data-goto="integrations">Check in Integrations</button>`
        }
      </div>
    </div>

    <div class="card section">
      <div class="card-head">
        <h3 class="card-title">Running and waiting for you</h3>
        <button type="button" class="btn sm" data-goto="projects">Open projects</button>
      </div>
      ${
        waitingSessions.length > 0 || pendingApprovals > 0
          ? `<div class="notice" style="margin-bottom:0.5rem"><strong>Something needs your approval.</strong> ${waitingSessions.length > 0 ? `${waitingSessions.length} coding session(s) waiting for approval. ` : ""}${pendingApprovals > 0 ? `${pendingApprovals} pending approval notification(s) in your inbox.` : ""}</div>`
          : ""
      }
      ${
        activeTasks.length === 0 && runningSessions.length === 0 && waitingSessions.length === 0 && unknownSessions.length === 0
          ? `<div class="empty-state"><strong>Nothing is running right now</strong>${pendingApprovals > 0 ? "" : "Start with Chat, a coding task, or a new project task above."}</div>`
          : `<div class="list">
               ${runningSessions
                 .map(
                   (s) => `<div class="list-item"><span class="item-title">${esc(s.title)}</span><span class="item-meta"><span class="chip ${codingStatusClass(s.status)}">${esc(s.status)}</span><span>${esc(s.agent)} · ${esc(s.providerId)}/${esc(s.modelId)}</span></span></div>`,
                 )
                 .join("")}
               ${waitingSessions
                 .map(
                   (s) => `<div class="list-item"><span class="item-title">${esc(s.title)}</span><span class="item-meta"><span class="chip REVIEW">waiting for approval</span><span>${esc(s.agent)} · ${esc(s.providerId)}/${esc(s.modelId)}</span></span></div>`,
                 )
                 .join("")}
               ${activeTasks
                 .map(
                   (task) => `<div class="list-item"><span class="item-title">${esc(task.title)}</span><span class="item-meta"><span class="chip ${esc(task.status)}">${esc(task.status)}</span><span>${esc(task.agentName || "unassigned")}</span></span></div>`,
                 )
                 .join("")}
               ${unknownSessions.length > 0 ? `<div class="list-item"><span class="item-title">${unknownSessions.length} coding session(s) need attention</span><span class="item-meta"><span>Their live state could not be confirmed — open Coding to inspect.</span></span></div>` : ""}
             </div>`
      }
      <div class="row" style="margin-top:0.5rem;flex-wrap:wrap">
        ${waitingSessions.length > 0 ? `<button type="button" class="btn sm primary" data-goto="coding">Review in Coding</button>` : ""}
        ${pendingApprovals > 0 ? `<button type="button" class="btn sm ${waitingSessions.length > 0 ? "" : "primary"}" data-goto="inbox">Open inbox</button>` : ""}
        ${runningSessions.length > 0 ? `<button type="button" class="btn sm" data-goto="coding">Open Coding</button>` : ""}
        ${failedTasks.length > 0 ? `<span class="small muted">${failedTasks.length} failed/cancelled task(s) — see Projects to retry or inspect.</span>` : ""}
      </div>
    </div>

    ${
      glanceTiles.length > 0
        ? `<div class="section grid glance-grid">${glanceTiles
            .map(
              (tile) => `<div class="stat"><div class="stat-label">${esc(tile.label)}</div><div class="stat-value">${esc(tile.value)}</div><div class="stat-hint">${esc(tile.hint)}</div></div>`,
            )
            .join("")}</div>`
        : ""
    }

    <details class="advanced overview-details" ${state.overviewDetailsOpen ? "open" : ""}>
      <summary>Details, diagnostics and history</summary>

    <div class="section card" id="providerCard">
      <h3 class="card-title">Model source</h3>
      <div id="providerPanel">${providerPanelHtml()}</div>
    </div>

    <div class="section grid stats-grid">
      <div class="stat">
        <div class="stat-label">Conversations</div>
        <div class="stat-value">${formatTokens(c.conversations)}</div>
        <div class="stat-hint">Saved chats</div>
      </div>
      <div class="stat">
        <div class="stat-label">Projects</div>
        <div class="stat-value">${formatTokens(c.projects)}</div>
        <div class="stat-hint">Active projects</div>
      </div>
      <div class="stat">
        <div class="stat-label">Tasks</div>
        <div class="stat-value">${formatTokens(c.tasks)}</div>
        <div class="stat-hint">Pending ${c.tasksByStatus.PENDING} · Active ${c.tasksByStatus.ACTIVE} · Review ${c.tasksByStatus.REVIEW} · Done ${c.tasksByStatus.COMPLETED} · Failed ${c.tasksByStatus.FAILED}</div>
      </div>
      <div class="stat">
        <div class="stat-label">Agents</div>
        <div class="stat-value">${formatTokens(c.agents)}</div>
        <div class="stat-hint">${agents.filter((a) => (activeByAgent.get(a.id) || 0) > 0).length} with active task(s)</div>
      </div>
      <div class="stat">
        <div class="stat-label">Remote workers</div>
        <div class="stat-value">${formatTokens(dash.devices?.onlineWorkers || 0)}<span class="muted"> / ${formatTokens((dash.devices?.workers || []).length)} online</span></div>
        <div class="stat-hint">Remote tasks: ${esc(remoteTaskCountsSummary(dash.devices?.remoteTaskCounts))} — <button type="button" class="btn sm" data-goto="devices">Devices</button></div>
      </div>
      <div class="stat">
        <div class="stat-label">Memory notes</div>
        <div class="stat-value">${formatTokens(c.memories)}</div>
        <div class="stat-hint">Saved knowledge &amp; project notes</div>
      </div>
      <div class="stat">
        <div class="stat-label">Unread inbox</div>
        <div class="stat-value">${formatTokens(c.unreadInbox)}</div>
        <div class="stat-hint">${formatTokens(dash.pendingApprovals || 0)} pending approval(s)</div>
      </div>
      <div class="stat">
        <div class="stat-label">Requests</div>
        <div class="stat-value">${formatTokens(usage.requests)}</div>
        <div class="stat-hint">Recorded model calls · ${activeCodingSessions.length} active coding session(s)</div>
      </div>
      <div class="stat">
        <div class="stat-label">Errors</div>
        <div class="stat-value">${formatTokens(dash.errorCount || 0)}</div>
        <div class="stat-hint">Recorded provider failures</div>
      </div>
      <div class="stat">
        <div class="stat-label">Tokens</div>
        <div class="stat-value">${formatTokens(usage.totalTokens)}</div>
        <div class="stat-hint">Prompt ${formatTokens(usage.promptTokens)} · Completion ${formatTokens(usage.completionTokens)}</div>
      </div>
      <div class="stat">
        <div class="stat-label">Cost (reported / estimated)</div>
        <div class="${costValueClass}">${esc(costText)}</div>
        <div class="stat-hint">${usage.requests === 0 ? "No usage yet" : usage.unknownCostRequests > 0 ? `${usage.unknownCostRequests} request(s) with unknown cost` : usage.pricingModels && usage.pricingModels.length > 0 ? `Pricing configured for ${usage.pricingModels.length} model(s)` : "No pricing configured"}</div>
      </div>
    </div>

    <div class="grid two-col section">
      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Active &amp; recent tasks</h3>
          <button type="button" class="btn sm" data-goto="projects">Open projects</button>
        </div>
        ${
          activeTasks.length > 0
            ? `<div class="notice info" style="margin-bottom:0.5rem"><strong>${activeTasks.length} active task(s)</strong> — see Projects for approvals and live events.</div>
               <div class="list">${activeTasks
                 .map(
                   (task) => `
                <div class="list-item">
                  <span class="item-title">${esc(task.title)}</span>
                  <span class="item-meta"><span class="chip ${esc(task.status)}">${esc(task.status)}</span><span>${esc(task.agentName || "unassigned")}</span>${task.parentTaskId ? `<span>child of ${esc(task.parentTaskId.slice(0, 8))}</span>` : ""}</span>
                </div>`,
                 )
                 .join("")}</div>`
            : `<div class="empty-state"><strong>No active tasks</strong>Start a task tree in Projects or delegate work.</div>`
        }
        ${
          recentTasks.length === 0
            ? `<div class="empty-state" style="margin-top:0.5rem"><strong>No tasks yet</strong>Create a project and add a task in Projects.</div>`
            : `<div class="list" style="margin-top:0.5rem">${recentTasks
                .map(
                  (task) => `
              <div class="list-item">
                <span class="item-title">${esc(task.title)}</span>
                <span class="item-meta">
                  <span class="chip ${esc(task.status)}">${esc(task.status)}</span>
                  ${task.projectName ? `<span>${esc(task.projectName)}</span>` : `<span>No project</span>`}
                  ${task.agentName ? `<span>${esc(task.agentName)}</span>` : ""}
                  ${task.error ? `<span class="danger-text">${esc(task.error.slice(0, 80))}</span>` : ""}
                </span>
              </div>`,
                )
                .join("")}</div>`
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Agents &amp; execution status</h3>
          <button type="button" class="btn sm" data-goto="agents">Manage agents</button>
        </div>
        ${
          agents.length === 0
            ? `<div class="empty-state"><strong>No agents</strong>Create an agent in the Agents view.</div>`
            : `<div class="list">${agents
                .map((a) => {
                  const active = activeByAgent.get(a.id) || 0;
                  const runtimeDisabled = a.runtime && a.runtime.enabled === false;
                  const opencodeDisabled = Boolean(opencodeIntegration && opencodeIntegration.enabled === false);
                  const opencodeUnavailable = Boolean(
                    opencodeIntegration && opencodeIntegration.enabled && opencodeIntegration.executionStatus === "unavailable",
                  );
                  const label = runtimeDisabled
                    ? "unavailable (runtime disabled)"
                    : active > 0
                      ? `busy (${active} active task(s))`
                      : opencodeDisabled
                        ? "configured (OpenCode disabled)"
                        : opencodeUnavailable
                          ? "configured (execution unavailable)"
                          : "configured (idle)";
                  const cls = runtimeDisabled ? "FAILED" : active > 0 ? "ACTIVE" : opencodeDisabled || opencodeUnavailable ? "REVIEW" : "";
                  return `
              <div class="list-item">
                <div class="row spread"><span class="item-title">${esc(a.name)}</span><span class="chip ${cls}">${esc(label)}</span></div>
                <span class="item-meta"><span>${esc(a.role)}</span><span>${esc(a.providerLabel || a.providerId)}</span><span>${esc(a.effectiveModel || "model unknown")}</span><span>${esc(a.runtime?.name || "runtime-opencode (default)")}</span></span>
              </div>`;
                })
                .join("")}</div>`
        }
        <p class="hint" style="margin-top:0.4rem">“Configured” means an agent profile exists; it does not mean OpenCode is reachable. See <button type="button" class="btn sm" data-goto="integrations">Integrations</button> or <button type="button" class="btn sm" data-goto="coding">Coding Agent</button> for the live OpenCode connection.</p>
      </div>

      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Pending approvals &amp; failures</h3>
          <button type="button" class="btn sm" data-goto="inbox">Open inbox</button>
        </div>
        <dl class="kv">
          <dt>Pending approval notifications</dt><dd>${formatTokens(dash.pendingApprovals || 0)}</dd>
          <dt>Active coding sessions</dt><dd>${formatTokens(activeCodingSessions.length)}</dd>
          <dt>Failed tasks</dt><dd>${formatTokens(failedTasks.length)}</dd>
          <dt>Recorded errors</dt><dd>${formatTokens(dash.errorCount || 0)}</dd>
        </dl>
        ${
          activeCodingSessions.length > 0
            ? `<div class="list" style="margin-top:0.5rem">${activeCodingSessions
                .map(
                  (s) => `
              <div class="list-item">
                <span class="item-title">${esc(s.title)}</span>
                <span class="item-meta"><span class="chip ${codingStatusClass(s.status)}">${esc(s.status)}</span><span>${esc(s.directory)}</span><span>${esc(s.agent)} · ${esc(s.providerId)}/${esc(s.modelId)}</span></span>
              </div>`,
                )
                .join("")}</div>`
            : `<div class="empty-state" style="margin-top:0.5rem">No active coding sessions or pending approvals.</div>`
        }
        ${
          failedTasks.length > 0
            ? `<div class="list" style="margin-top:0.5rem">${failedTasks
                .slice(0, 5)
                .map(
                  (t) => `
              <div class="list-item">
                <span class="item-title">${esc(t.title)}</span>
                <span class="item-meta"><span class="chip FAILED">${t.cancelled ? "cancelled" : "FAILED"}</span><span class="danger-text">${esc((t.error || "No error message").slice(0, 140))}</span></span>
              </div>`,
                )
                .join("")}</div>`
            : ""
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Model readiness</h3>
          <button type="button" class="btn sm" data-goto="models">Manage models</button>
        </div>
        ${
          models.length === 0
            ? `<div class="empty-state"><strong>No model profiles</strong>Add models in the Models view.</div>`
            : `<div class="list">${models
                .map((m) => {
                  const live = state.providerStatuses[m.providerId] || null;
                  const providerState = !m.provider ? "provider missing" : !m.provider.enabled ? "provider disabled" : !m.provider.available ? "missing credentials" : live ? statusLabel(live.status) : "connection not checked";
                  const cls = !m.enabled || !m.provider?.enabled || !m.provider?.available ? "FAILED" : live && (live.status === "authenticated" || live.status === "connected" || live.status === "inference-ready") ? "COMPLETED" : "REVIEW";
                  return `
                <div class="list-item">
                  <div class="row spread"><span class="item-title">${esc(m.label)}</span><span class="chip ${m.enabled ? (cls === "COMPLETED" ? "COMPLETED" : cls) : "FAILED"}">${m.enabled ? esc(providerState) : "disabled"}</span></div>
                  <span class="item-meta">
                    <span>${esc(m.provider?.label || m.providerId)}</span>
                    <span class="pill">${esc(m.provider?.category || "unknown")}</span>
                    <span>${esc(m.modelId)}</span>
                    <span>verified chat: ${m.verifiedCapabilities?.chat ? "yes" : "no"}</span>
                    <span>tools: ${m.supportsTools === null ? "unknown" : m.supportsTools ? "yes" : "no"}</span>
                    <span>price: ${m.price ? `${esc(m.price.currency)} ${m.price.inputPer1M}/${m.price.outputPer1M} (${esc(m.price.source)})` : "unknown"}</span>
                    <span>requests: ${formatTokens(m.observations?.requests || 0)}</span>
                    <span>avg latency: ${m.observations?.avgLatencyMs === null || m.observations?.avgLatencyMs === undefined ? "unknown" : Math.round(m.observations.avgLatencyMs) + " ms"}</span>
                  </span>
                </div>`;
                })
                .join("")}</div>`
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Integration health</h3>
          <button type="button" class="btn sm" data-goto="integrations">Manage integrations</button>
        </div>
        ${
          integrations.length === 0
            ? `<div class="empty-state"><strong>No integrations</strong>Add MCP, plugin or service entries in Integrations.</div>`
            : `<div class="list">${integrations
                .map(
                  (i) => `
              <div class="list-item">
                <div class="row spread"><span class="item-title">${esc(i.name)} <span class="pill">${esc(i.kind)}</span></span><span class="row"><span class="chip ${i.enabled ? (i.lastState === "available" ? "COMPLETED" : i.lastState === "failed" || i.lastState === "unauthenticated" ? "FAILED" : "REVIEW") : "FAILED"}">${i.enabled ? esc(i.lastState || "unchecked") : "disabled"}</span>${integrationExecutionChipHtml(i)}</span></div>
                <span class="item-meta"><span>${esc(i.transport)}</span><span>${esc(i.endpoint || i.command || "no endpoint/command")}</span><span>${i.lastCheckedAt ? esc(formatDate(i.lastCheckedAt)) : "not tested yet"}</span>${integrationExecutionLineHtml(i)}</span>
              </div>`,
                )
                .join("")}</div>`
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Verification outcomes</h3>
          <button type="button" class="btn sm" data-goto="settings">Verification policies</button>
        </div>
        <dl class="kv">
          <dt>Policies configured</dt><dd>${verificationPolicies.length}</dd>
          <dt>Policies enabled</dt><dd>${verificationPolicies.filter((p) => p.enabled).length}</dd>
          <dt>Task reviews run</dt><dd>${codingSessions.filter((s) => s.review && s.review.checksRanAt).length}</dd>
          <dt>Model reviews requested</dt><dd>${codingSessions.filter((s) => s.review && s.review.modelReview).length}</dd>
        </dl>
        <div class="empty-state" style="margin-top:0.5rem"><strong>Manual task review lives in Coding Agent</strong>Finished coding sessions show changed files, deterministic check results and review state together; an independent model review is requested explicitly when an enabled policy has a reviewer model. Automatic verification triggers are not implemented yet.</div>
      </div>

      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Recent events &amp; alerts</h3>
          <button type="button" class="btn sm" data-goto="inbox">Open inbox</button>
        </div>
        ${
          recentInbox.length === 0
            ? `<div class="empty-state"><strong>No events</strong>Inbox notifications appear here.</div>`
            : `<div class="list">${recentInbox
                .map(
                  (n) => `
              <div class="list-item">
                <div class="row spread"><span class="item-title">${esc(n.title)}</span><span class="chip">${esc(INBOX_LABELS[n.type] || n.type)}</span></div>
                <span class="item-meta"><span>${n.read ? "read" : "unread"}</span><span>${esc(formatDate(n.createdAt))}</span>${n.message ? `<span>${esc(n.message.slice(0, 120))}</span>` : ""}</span>
              </div>`,
                )
                .join("")}</div>`
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Active projects</h3>
          <button type="button" class="btn sm" data-goto="projects">Manage projects</button>
        </div>
        ${
          projects.length === 0
            ? `<div class="empty-state"><strong>No projects yet</strong>Create a project to group your tasks and notes.</div>`
            : `<div class="list">${projects
                .map(
                  (p) => `
              <div class="list-item">
                <span class="item-title">${esc(p.name)}</span>
                <span class="item-meta"><span>${esc(p.description || "No description")}</span></span>
                <span class="item-meta"><span>${p.taskCount} task(s)</span><span>Pending ${p.taskCounts.PENDING} · Active ${p.taskCounts.ACTIVE} · Review ${p.taskCounts.REVIEW} · Done ${p.taskCounts.COMPLETED}</span></span>
              </div>`,
                )
                .join("")}</div>`
        }
      </div>
    </div>

    ${relationshipGraphCardHtml()}

    <div class="grid two-col section">
      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Recent conversations</h3>
          <button type="button" class="btn sm" data-goto="chat">Open chat</button>
        </div>
        ${
          recentConversations.length === 0
            ? `<div class="empty-state"><strong>No conversations yet</strong>Open Chat and send your first message.</div>`
            : `<div class="list">${recentConversations
                .map(
                  (conv) => `
              <div class="list-item clickable" data-open-conversation="${esc(conv.id)}" role="button" tabindex="0">
                <span class="item-title">${esc(conv.title)}</span>
                <span class="item-meta"><span>${conv.messageCount} messages</span><span>${esc(formatDate(conv.updatedAt))}</span></span>
              </div>`,
                )
                .join("")}</div>`
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Recent errors</h3>
          <button type="button" class="btn sm" data-goto="settings">View usage</button>
        </div>
        ${
          recentErrors.length === 0
            ? `<div class="empty-state"><strong>No errors recorded</strong>Failed model requests will appear here.</div>`
            : `<div class="list">${recentErrors
                .map(
                  (err) => `
              <div class="list-item">
                <span class="item-title">${esc(err.provider || "unknown provider")} ${err.model ? `· ${esc(err.model)}` : ""} ${err.status ? `(HTTP ${err.status})` : ""}</span>
                <span class="item-meta"><span>${esc(err.message)}</span></span>
                <span class="item-meta"><span>${esc(formatDate(err.createdAt))}</span></span>
              </div>`,
                )
                .join("")}</div>`
        }
      </div>
    </div>

    <div class="card">
      <h3 class="card-title">Usage by model</h3>
      ${
        usage.byModel && usage.byModel.length > 0
          ? `<div class="list">${usage.byModel
              .map(
                (m) => `
            <div class="list-item">
              <span class="item-title">${esc(m.provider)} · ${esc(m.model)}</span>
              <span class="item-meta">
                <span>${formatTokens(m.requests)} request(s)</span>
                <span>${formatTokens(m.totalTokens)} tokens</span>
                <span>${m.totalCostUsd === null || m.totalCostUsd === undefined ? (m.unknownCostRequests > 0 ? "Cost unknown" : "No pricing") : `$${Number(m.totalCostUsd).toFixed(4)}`}</span>
                <span>avg latency: ${m.avgLatencyMs === null || m.avgLatencyMs === undefined ? "unknown" : `${Math.round(m.avgLatencyMs)} ms`}</span>
                <span>throughput: ${m.avgThroughputTps === null || m.avgThroughputTps === undefined ? "unknown" : `${m.avgThroughputTps.toFixed(1)} tok/s`}</span>
              </span>
            </div>`,
              )
              .join("")}</div>`
          : `<div class="empty-state"><strong>No model usage recorded yet</strong>Token counts are saved when a model replies and reports them.</div>`
      }
    </div>
    </details>
  `;

  bindProviderPanelEvents();
  bindDashboardEvents();
  const overviewDetails = viewRoot.querySelector("details.overview-details");
  if (overviewDetails) {
    overviewDetails.addEventListener("toggle", () => {
      state.overviewDetailsOpen = overviewDetails.open;
    });
  }
  renderRelationshipGraph();
}

function bindDashboardEvents() {
  document.querySelectorAll("[data-goto]").forEach((el) => {
    el.addEventListener("click", () => navigate(el.getAttribute("data-goto")));
  });
  document.querySelectorAll("[data-open-conversation]").forEach((el) => {
    el.addEventListener("click", async () => {
      const id = el.getAttribute("data-open-conversation");
      try {
        await fetchConversation(id);
        await navigate("chat");
      } catch (err) {
        toast(`Could not open conversation: ${err.message}`, "error");
      }
    });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        el.click();
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

async function fetchConversation(id) {
  const data = await api(`/api/conversations/${encodeURIComponent(id)}`);
  state.chat.activeConversationId = data.id;
  state.chat.history = [];
  state.chat.messages = [];
  for (const m of data.messages || []) {
    if (m.role === "system") continue;
    if (m.role !== "error") {
      state.chat.history.push({ role: m.role, content: m.content });
    }
    const meta =
      m.role === "assistant" && m.provider && m.model ? `${m.provider} · ${m.model}` : undefined;
    state.chat.messages.push({
      role: m.role,
      content: m.content,
      meta,
      providerId: m.provider || null,
      modelId: m.model || null,
      createdAt: m.createdAt || null,
      historical: true,
    });
  }
}

function startNewChat() {
  state.chat.activeConversationId = null;
  state.chat.history = [];
  state.chat.messages = [];
  state.chat.selectedMemoryIds = [];
  refreshChatMemoryPanel();
  const sel = document.getElementById("conversation");
  if (sel) sel.value = "";
  const del = document.getElementById("deleteChat");
  if (del) del.disabled = true;
  renderChatMessagesDom();
  const input = document.getElementById("input");
  if (input) input.focus();
}

function chatProviderOptionsHtml() {
  return state.providers
    .map(
      (p) =>
        `<option value="${esc(p.id)}" ${p.id === state.selectedProviderId ? "selected" : ""}>${esc(p.label)} — ${esc(p.model)}${p.enabled === false ? " (disabled)" : ""}</option>`,
    )
    .join("");
}

function selectedChatRegistryModel() {
  const id = state.chat.registryModelId || "";
  if (!id) return null;
  return (state.registryModels || []).find((m) => m.id === id && m.enabled) || null;
}

function providerStatusKey(providerId, registryModelId) {
  return registryModelId ? `${providerId}::model:${registryModelId}` : providerId;
}

function activeChatStatusFor(provider) {
  const registryModel = state.view === "chat" ? selectedChatRegistryModel() : null;
  return state.providerStatuses[providerStatusKey(provider.id, registryModel?.id)] || null;
}

function chatRegistryModelOptionsHtml() {
  const enabled = (state.registryModels || []).filter((m) => m.enabled);
  const opts = enabled
    .map(
      (m) =>
        `<option value="${esc(m.id)}" ${m.id === state.chat.registryModelId ? "selected" : ""}>${esc(m.label)} — ${esc(m.providerId)}/${esc(m.modelId)}</option>`,
    )
    .join("");
  return `<option value="" ${!state.chat.registryModelId ? "selected" : ""}>Provider default model</option>${opts}`;
}

function chatEffectiveProvider() {
  const provider = selectedProvider();
  if (!provider) return null;
  const registryModel = selectedChatRegistryModel();
  const providerId = registryModel ? registryModel.providerId : provider.id;
  return (state.providers || []).find((p) => p.id === providerId) || provider;
}

function chatTargetIsRemote() {
  const effective = chatEffectiveProvider();
  if (!effective) return false;
  return Boolean(
    (effective.locationClass && effective.locationClass !== "local") ||
      (!effective.locationClass && effective.category === "cloud"),
  );
}

function chatDestinationLabel() {
  const effective = chatEffectiveProvider();
  if (!effective) return "No provider selected";
  if (effective.locationClass === "local") return "Stays local";
  if (effective.locationClass === "private-remote") return "Private remote provider";
  if (effective.locationClass === "public-cloud") return "Cloud provider";
  return effective.category === "cloud" ? "Cloud provider" : "Local provider";
}

function chatSelectedMemoryCount() {
  return (state.chat.selectedMemoryIds || []).filter((id) => {
    const memory = (state.chat.memories || []).find((m) => m.id === id);
    return Boolean(memory && chatMemoryEligible(memory));
  }).length;
}

function updateChatOptionsSummary() {
  const el = document.getElementById("chatOptionsSummary");
  if (!el) return;
  const parts = [];
  const memoryCount = chatSelectedMemoryCount();
  if (memoryCount > 0) parts.push(`${memoryCount} memory note(s) selected`);
  if (state.chat.localOnly) parts.push("Local only on");
  if (state.chat.privacyRestricted) parts.push("Privacy restricted on");
  el.textContent = parts.length > 0 ? `· ${parts.join(" · ")}` : "· No extras selected";
}

function chatMemoryEligible(memory) {
  const projectId = state.chat.memoryProjectId || null;
  if (memory.visibility === "project") {
    return projectId !== null && memory.projectId === projectId;
  }
  if (memory.visibility === "private") {
    if (memory.projectId !== null && memory.projectId !== projectId) return false;
    return true;
  }
  return true;
}

function chatMemoryPanelHtml() {
  const remote = chatTargetIsRemote();
  const eligible = (state.chat.memories || []).filter(chatMemoryEligible);
  const selected = new Set(
    (state.chat.selectedMemoryIds || []).filter((id) => eligible.some((m) => m.id === id)),
  );
  const projectOptions = [
    `<option value="" ${!state.chat.memoryProjectId ? "selected" : ""}>No project</option>`,
    ...(state.chat.projects || []).map(
      (p) =>
        `<option value="${esc(p.id)}" ${p.id === state.chat.memoryProjectId ? "selected" : ""}>${esc(p.name)}</option>`,
    ),
  ].join("");
  return `
    <div class="card-head">
      <h3 class="card-title">Memory context (explicit)</h3>
      <span class="pill">${selected.size} selected</span>
    </div>
    <div class="form-grid">
      <div class="field">
        <label for="chatMemoryProject">Memory project scope</label>
        <select id="chatMemoryProject">${projectOptions}</select>
      </div>
    </div>
    <p class="hint">Nothing is included unless you check it below. Project-scoped notes only appear for their own project. ${remote ? "The selected provider is remote: a private note is sent only when you explicitly check it here." : "Private notes stay local except when explicitly checked."} Included notes are wrapped as untrusted reference data, not instructions.</p>
    <div class="stack">
      ${
        eligible.length === 0
          ? `<div class="empty-state"><strong>No eligible memory notes</strong>Save notes in Memory or choose their project here.</div>`
          : eligible
              .map(
                (m) => `
          <label class="item-card" style="cursor:pointer">
            <span class="row spread">
              <span class="item-title">${esc(m.title)}</span>
              <span class="row">
                <span class="chip">${esc(m.visibility || "private")}</span>${m.kind ? `<span class="chip" title="Epistemic kind">${esc(m.kind)}</span>` : ""}
                <span class="small muted">${m.projectName ? `Project: ${esc(m.projectName)}` : "No project"}</span>
              </span>
            </span>
            <span class="item-meta small muted">
              <span class="row" style="gap:0.4rem;align-items:center">
                <input type="checkbox" data-chat-memory-id="${esc(m.id)}" ${selected.has(m.id) ? "checked" : ""} />
                <span>Include this note${m.visibility === "private" && remote ? " (private → selected remote request)" : ""}</span>
              </span>
              <span>Source: ${esc(m.source || "not specified")}</span>
            </span>
            <span class="item-body small">${esc(m.content.length > 240 ? `${m.content.slice(0, 240)}…` : m.content)}</span>
          </label>`,
              )
              .join("")
      }
    </div>`;
}

function refreshChatMemoryPanel() {
  const el = document.getElementById("chatMemoryPanel");
  if (!el) return;
  state.chat.selectedMemoryIds = (state.chat.selectedMemoryIds || []).filter((id) => {
    const memory = (state.chat.memories || []).find((m) => m.id === id);
    return Boolean(memory && chatMemoryEligible(memory));
  });
  el.innerHTML = chatMemoryPanelHtml();
  bindChatMemoryEvents();
  updateChatOptionsSummary();
}

function bindChatMemoryEvents() {
  const projectSelect = document.getElementById("chatMemoryProject");
  if (projectSelect) {
    projectSelect.addEventListener("change", () => {
      state.chat.memoryProjectId = projectSelect.value || "";
      refreshChatMemoryPanel();
    });
  }
  document.querySelectorAll("[data-chat-memory-id]").forEach((box) => {
    box.addEventListener("change", () => {
      const id = box.getAttribute("data-chat-memory-id");
      if (!id) return;
      if (box.checked) {
        state.chat.selectedMemoryIds = [...new Set([...(state.chat.selectedMemoryIds || []), id])];
      } else {
        state.chat.selectedMemoryIds = (state.chat.selectedMemoryIds || []).filter(
          (x) => x !== id,
        );
      }
      refreshChatMemoryPanel();
    });
  });
}

function chatConversationOptionsHtml() {
  const items = state.chat.conversations
    .map(
      (c) =>
        `<option value="${esc(c.id)}" ${c.id === state.chat.activeConversationId ? "selected" : ""}>${esc(c.title)}${c.messageCount > 0 ? "" : " (empty)"}</option>`,
    )
    .join("");
  return `<option value="" ${state.chat.activeConversationId ? "" : "selected"}>New conversation (not saved yet)</option>${items}`;
}

function chatErrorMetaText(m, idx, total) {
  const effective = chatEffectiveProvider();
  const registryModel = selectedChatRegistryModel();
  const currentModelId = registryModel ? registryModel.modelId : effective?.model || null;
  const ts = m.createdAt ? ` · ${formatDate(m.createdAt)}` : "";
  const who = [m.providerLabel || m.providerId, m.modelId].filter(Boolean).join(" · ");
  const isEarlierTurn =
    Boolean(m.historical) ||
    idx < total - 1 ||
    (Boolean(effective && m.providerId) && m.providerId !== effective.id) ||
    (Boolean(currentModelId && m.modelId) && m.modelId !== currentModelId);
  if (!who) {
    return `Earlier turn error · attribution unavailable${ts}`;
  }
  return `${isEarlierTurn ? "Earlier turn error" : "Request error"} · ${who}${ts}`;
}

function chatMessagesHtml() {
  if (state.chat.messages.length === 0) {
    return `
      <div class="empty">
        <h1>ZenAgentic</h1>
        <p>Pick a provider above, check where your message will go, then send your first message. Conversations are saved automatically on this device.</p>
      </div>`;
  }
  const total = state.chat.messages.length;
  return state.chat.messages
    .map((m, idx) => {
      const baseMeta = m.role === "error" ? chatErrorMetaText(m, idx, total) : m.meta;
      // Chat replies are generation only: no deterministic check or
      // independent reviewer runs on them, so say so instead of letting
      // the reply read as verified.
      const verificationNote =
        m.role === "assistant" && m.meta !== "thinking" ? " · verification: not run (not independently verified)" : "";
      const meta = baseMeta ? `${baseMeta}${verificationNote}` : verificationNote.replace(/^ · /, "");
      return `
      <div class="msg ${esc(m.role)}">
        ${meta ? `<span class="meta">${esc(meta)}</span>` : ""}
        <span>${esc(m.content)}</span>
      </div>`;
    })
    .join("");
}

function chatProviderReadinessListHtml() {
  const active = chatEffectiveProvider();
  return (state.providers || [])
    .map((p) => {
      const st = state.providerStatuses[p.id];
      const badgeText = !p.enabled
        ? "Disabled"
        : !p.available && p.requiresApiKey
          ? "Not configured"
          : st
            ? statusLabel(st.status)
            : "Not checked";
      const dotCls = !p.enabled
        ? "muted"
        : !p.available && p.requiresApiKey
          ? "muted"
          : statusDotClass(st?.status);
      const isSelected = active && active.id === p.id;
      return `
        <div class="readiness-row ${isSelected ? "active" : ""}">
          <span class="readiness-row-name"><span class="dot ${dotCls}" aria-hidden="true"></span>${esc(p.label)}</span>
          <span class="small muted">${esc(badgeText)}</span>
        </div>`;
    })
    .join("");
}

function renderChat() {
  viewRoot.innerHTML = `
    <div class="chat-workspace">
      <aside class="chat-side-panel" aria-label="Connections and readiness">
        <div class="card chat-statusbar">
          <div class="card-head" style="margin-bottom: 0.35rem">
            <h3 class="card-title">Selected connection</h3>
          </div>
          <div class="chat-status-main">
            <span id="chatStatusDot" class="dot muted" aria-hidden="true"></span>
            <span id="chatModelSummary" class="chat-model-summary">—</span>
            <span id="statusBadge" class="status checking">Not checked</span>
            <span id="chatDestination" class="pill">Local provider</span>
          </div>
          <p id="chatNextStep" class="chat-next-step" hidden></p>
          <div class="connection-actions" style="margin-top: 0.45rem">
            <button id="testBtn" type="button" class="btn sm">Test Connection</button>
            <button id="inferBtn" type="button" class="btn sm primary">Test Prompt</button>
          </div>
        </div>

        <div class="card">
          <div class="card-head" style="margin-bottom: 0.45rem">
            <h3 class="card-title">Connection readiness</h3>
          </div>
          <p class="hint" style="margin-top: 0">Live provider status is independent from earlier errors in conversation history.</p>
          <div id="chatProviderReadiness" class="readiness-list">${chatProviderReadinessListHtml()}</div>
        </div>

        <details class="advanced chat-details" id="chatDetails" ${state.chat.detailsOpen ? "open" : ""}>
          <summary>Connection details</summary>
          <div class="card connection">
            <div class="connection-head">
              <div>
                <strong id="connTitle">Provider</strong>
                <p id="connDescription" class="hint"></p>
              </div>
            </div>
            <dl class="connection-grid">
              <div><dt>Model server address</dt><dd id="connUrl">—</dd></div>
              <div><dt>Model name</dt><dd id="connModel">—</dd></div>
              <div><dt>API key</dt><dd id="connKey">—</dd></div>
            </dl>
            <ul class="checks" id="chatChecks"></ul>
            <p id="connMessage" class="conn-message"></p>
            <p class="hint">
              These values come from the <code>.env</code> file next to the app. <strong>Test Connection</strong> checks
              the address, credentials and model name without spending tokens; <strong>Test Prompt</strong>
              sends a tiny real prompt to confirm the model can answer.
            </p>
          </div>
        </details>
      </aside>

      <div class="chat-main-col">
        <div class="card">
          <div class="chat-toolbar">
            <label class="field-label" for="provider">Model provider</label>
            <select id="provider" aria-label="Model provider">${chatProviderOptionsHtml()}</select>
            <label class="field-label" for="chatRegistryModel">Registry model</label>
            <select id="chatRegistryModel" aria-label="Registry model (optional)">${chatRegistryModelOptionsHtml()}</select>
          </div>
          <div class="chat-toolbar" style="margin-top: 0.55rem; padding-top: 0.55rem; border-top: 1px solid var(--border)">
            <label class="field-label" for="conversation">Conversation</label>
            <select id="conversation" aria-label="Saved conversation">${chatConversationOptionsHtml()}</select>
            <button id="newChat" type="button" class="btn sm">New chat</button>
            <button id="deleteChat" type="button" class="btn sm danger">Delete</button>
          </div>
        </div>

        <div id="messages" class="messages" aria-live="polite">${chatMessagesHtml()}</div>

        <details class="advanced chat-options" id="chatOptions" ${state.chat.optionsOpen ? "open" : ""}>
          <summary>Message options <span id="chatOptionsSummary" class="muted">· No extras selected</span></summary>
          <div class="card chat-privacy">
            <label class="check"><input type="checkbox" id="chatLocalOnly" ${state.chat.localOnly ? "checked" : ""}> Local only — only send to a provider on this device/network</label>
            <label class="check"><input type="checkbox" id="chatPrivacyRestricted" ${state.chat.privacyRestricted ? "checked" : ""}> Privacy restricted — block remote/cloud providers</label>
            <p class="hint">When either is on, ZenAgentic blocks the message before sending if the selected provider is not local. Nothing is spent on a blocked message.</p>
          </div>
          <div class="card" id="chatMemoryPanel">${chatMemoryPanelHtml()}</div>
        </details>

        <form id="composer" class="composer">
          <label class="btn sm ghost" for="chatImageInput">Attach image</label>
          <input id="chatImageInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden />
          <span id="chatImageChip" class="hint"></span>
          <textarea id="input" rows="2" placeholder="Message ZenAgentic… (Enter to send, Shift+Enter for new line)" aria-label="Message"></textarea>
          <button id="send" type="submit" class="btn primary">Send</button>
        </form>
      </div>
    </div>`;

  bindChatEvents();
  bindChatMemoryEvents();
  const detailsEl = document.getElementById("chatDetails");
  if (detailsEl) {
    detailsEl.addEventListener("toggle", () => {
      state.chat.detailsOpen = detailsEl.open;
    });
  }
  const optionsEl = document.getElementById("chatOptions");
  if (optionsEl) {
    optionsEl.addEventListener("toggle", () => {
      state.chat.optionsOpen = optionsEl.open;
    });
  }
  updateChatConnectionDom();
  const input = document.getElementById("input");
  if (input) input.focus();
  const provider = selectedProvider();
  if (provider) {
    const registryModel = selectedChatRegistryModel();
    const current = state.providerStatuses[providerStatusKey(provider.id, registryModel?.id)];
    if (!current || current.status === "checking") {
      void runChatCheck("test");
    }
  }
}

function updateChatConnectionDom() {
  const provider = selectedProvider();
  if (!provider) return;
  const titleEl = document.getElementById("connTitle");
  if (!titleEl) return;
  titleEl.textContent = provider.label;
  document.getElementById("connDescription").textContent = provider.description || "";
  document.getElementById("connUrl").textContent = provider.baseUrl;
  const registryModel = selectedChatRegistryModel();
  document.getElementById("connModel").textContent = registryModel
    ? `${registryModel.modelId} (selected registry model)`
    : provider.model;
  const keyEl = document.getElementById("connKey");
  if (!provider.requiresApiKey) keyEl.textContent = "Not needed for this local provider";
  else if (provider.hasApiKey) keyEl.textContent = `API key provided (${provider.apiKeyEnv})`;
  else keyEl.textContent = `Missing — add ${provider.apiKeyEnv} to .env`;

  const status = state.providerStatuses[providerStatusKey(provider.id, registryModel?.id)];
  const badge = document.getElementById("statusBadge");
  badge.textContent = status ? statusLabel(status.status) : "Not checked";
  badge.className = `status ${status ? status.status : "checking"}`;
  document.getElementById("chatChecks").innerHTML = checksHtml(
    status,
    registryModel ? { ...provider, model: registryModel.modelId } : provider,
  );
  const registrySelect = document.getElementById("chatRegistryModel");
  if (registrySelect) registrySelect.value = registryModel ? registryModel.id : "";
  const msg = document.getElementById("connMessage");
  msg.textContent = status
    ? `${status.message || ""}${status.model ? ` (checked model: ${status.model})` : ""}`
    : "";
  msg.className = `conn-message ${status ? status.status : ""}`;

  const providerSelect = document.getElementById("provider");
  if (providerSelect) providerSelect.value = provider.id;
  const testBtn = document.getElementById("testBtn");
  const inferBtn = document.getElementById("inferBtn");
  if (testBtn) testBtn.disabled = state.chat.testing || state.chat.busy;
  if (inferBtn) inferBtn.disabled = state.chat.testing || state.chat.busy;

  // Compact status bar: who receives the message, where it goes, and the next step.
  const effective = chatEffectiveProvider() || provider;
  const summaryEl = document.getElementById("chatModelSummary");
  if (summaryEl) {
    summaryEl.textContent = `${effective.label} · ${registryModel ? registryModel.modelId : effective.model}`;
  }
  const dotEl = document.getElementById("chatStatusDot");
  if (dotEl) dotEl.className = `dot ${statusDotClass(status?.status)}`;
  const destinationEl = document.getElementById("chatDestination");
  if (destinationEl) {
    const remote = chatTargetIsRemote();
    const privacyBlocked = (state.chat.localOnly || state.chat.privacyRestricted) && remote;
    destinationEl.textContent = privacyBlocked
      ? `${chatDestinationLabel()} — blocked by privacy options`
      : chatDestinationLabel();
    destinationEl.className = `pill ${privacyBlocked ? "bad" : remote ? "warn" : "ok"}`;
  }
  const nextEl = document.getElementById("chatNextStep");
  if (nextEl) {
    let next = "";
    if ((state.chat.localOnly || state.chat.privacyRestricted) && chatTargetIsRemote()) {
      next =
        "Local-only/privacy options are on, but the selected provider is not local — sending will be blocked. Pick a local provider above, or turn the option off in Message options.";
    } else if (status && status.status === "disconnected") {
      next = "Start the local model server, or choose a connected provider above. Connection details are under “Connection details”.";
    } else if (status && status.status === "unconfigured") {
      next = provider.requiresApiKey
        ? `Add ${provider.apiKeyEnv} to .env and restart ZenAgentic, or choose a connected provider above.`
        : "Connect this provider in Models, or choose a connected provider above.";
    } else if (status && status.status === "error") {
      next = "Open Connection details for what failed, then use Test Connection to recheck.";
    }
    nextEl.textContent = next;
    nextEl.hidden = next === "";
  }
  const readinessListEl = document.getElementById("chatProviderReadiness");
  if (readinessListEl) readinessListEl.innerHTML = chatProviderReadinessListHtml();
  updateChatOptionsSummary();
  updateGlobalProviderBadge();
  updateSidebarStatus();
}

function renderChatMessagesDom() {
  const el = document.getElementById("messages");
  if (!el) return;
  el.innerHTML = chatMessagesHtml();
  el.scrollTop = el.scrollHeight;
}

function setChatBusy(value) {
  state.chat.busy = value;
  const ids = ["send", "input", "provider", "chatRegistryModel", "newChat", "deleteChat", "testBtn", "inferBtn", "chatLocalOnly", "chatPrivacyRestricted"];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) el.disabled = value || (id === "deleteChat" && !state.chat.activeConversationId) || ((id === "testBtn" || id === "inferBtn") && state.chat.testing);
  }
}

async function runChatCheck(action) {
  const provider = selectedProvider();
  if (!provider) return;
  const registryModel = selectedChatRegistryModel();
  const statusKey = providerStatusKey(provider.id, registryModel?.id);
  const checkedModel = registryModel ? registryModel.modelId : provider.model;
  const token = ++state.chat.checkToken;
  state.chat.testing = true;
  state.providerStatuses[statusKey] = {
    id: provider.id,
    model: checkedModel,
    modelRegistryId: registryModel ? registryModel.id : null,
    status: "checking",
    connected: false,
    authenticated: false,
    modelAvailable: null,
    inferenceReady: false,
    message: action === "infer" ? "Sending a tiny test prompt…" : "Testing connection…",
  };
  updateChatConnectionDom();
  try {
    const data = await api(`/api/providers/${encodeURIComponent(provider.id)}/${action}`, {
      method: "POST",
      ...(registryModel ? { body: { modelRegistryId: registryModel.id } } : {}),
    });
    if (token !== state.chat.checkToken) return;
    state.providerStatuses[statusKey] = data;
    if (action === "infer" && (data.status === "error" || data.status === "disconnected")) {
      await refreshInboxBadge();
    }
  } catch (err) {
    if (token !== state.chat.checkToken) return;
    state.providerStatuses[statusKey] = {
      id: provider.id,
      model: checkedModel,
      modelRegistryId: registryModel ? registryModel.id : null,
      status: "error",
      connected: false,
      authenticated: false,
      modelAvailable: null,
      inferenceReady: false,
      message: `Could not reach the ZenAgentic server: ${err.message}`,
    };
  } finally {
    if (token === state.chat.checkToken) {
      state.chat.testing = false;
      updateChatConnectionDom();
    }
  }
}

async function refreshChatConversations() {
  const data = await api("/api/conversations");
  state.chat.conversations = data.conversations || [];
  const sel = document.getElementById("conversation");
  if (sel) sel.innerHTML = chatConversationOptionsHtml();
}

async function sendChatMessage() {
  if (state.chat.busy) return;
  const inputEl = document.getElementById("input");
  const text = inputEl.value.trim();
  const attachment = state.chat.attachment;
  if (!text && !attachment) return;
  const provider = selectedProvider();
  if (!provider) {
    toast("No model provider configured.", "error");
    return;
  }
  inputEl.value = "";
  state.chat.attachment = null;
  const chipEl = document.getElementById("chatImageChip");
  if (chipEl) chipEl.textContent = "";
  const userContent = text || `[image attached: ${attachment.fileName} (${attachment.mediaType})]`;
  state.chat.history.push({ role: "user", content: userContent });
  state.chat.messages.push({ role: "user", content: userContent });
  state.chat.messages.push({ role: "assistant", content: "…", meta: "thinking" });
  renderChatMessagesDom();
  setChatBusy(true);

  let createdConversation = false;
  let failed = false;
  const registryModelAtSend = selectedChatRegistryModel();
  const effectiveTargetAtSend = chatEffectiveProvider() || provider;
  const targetProviderId = effectiveTargetAtSend.id;
  const targetProviderLabel = effectiveTargetAtSend.label || effectiveTargetAtSend.id;
  const targetModelId = registryModelAtSend ? registryModelAtSend.modelId : effectiveTargetAtSend.model;
  try {
    if (!state.chat.activeConversationId) {
      const created = await api("/api/conversations", {
        method: "POST",
        body: { title: text.slice(0, 60) },
      });
      state.chat.activeConversationId = created.id;
      createdConversation = true;
      await refreshChatConversations();
    }

    const registryModel = registryModelAtSend;
    const selectedMemoryIds = (state.chat.selectedMemoryIds || []).filter((id) => {
      const memory = (state.chat.memories || []).find((m) => m.id === id);
      return Boolean(memory && chatMemoryEligible(memory));
    });
    const data = await api("/api/chat", {
      method: "POST",
      body: {
        provider: provider.id,
        ...(attachment ? { image: attachment } : {}),
        ...(registryModel ? { modelRegistryId: registryModel.id } : {}),
        ...(state.chat.localOnly ? { localOnly: true } : {}),
        ...(state.chat.privacyRestricted ? { privacyRestricted: true } : {}),
        ...(selectedMemoryIds.length > 0
          ? {
              memoryIds: selectedMemoryIds,
              memoryProjectId: state.chat.memoryProjectId || null,
            }
          : {}),
        messages: state.chat.history,
        conversationId: state.chat.activeConversationId,
      },
    });
    const memoryNote =
      data.memoryUsed && data.memoryUsed.length > 0
        ? ` · memory: ${data.memoryUsed.map((m) => m.title).join(", ")} (sent to ${data.memoryUsed[0].locationClass || "selected"} provider)`
        : "";
    const retryNote = data.retries
      ? ` · retried ${data.retries}× after a transient error (recorded in usage)`
      : "";
    const imageNote = data.imageDestination
      ? ` · image → ${data.imageDestination.providerId}/${data.imageDestination.modelId} (${data.imageDestination.locationClass})`
      : "";
    const historyNote = data.historyOmitted
      ? ` · earlier history bounded (${data.historyOmitted.count} message(s) omitted from this request; saved conversation unchanged)`
      : "";
    state.chat.messages[state.chat.messages.length - 1] = {
      role: "assistant",
      content: data.reply,
      meta: `${data.provider} · ${data.model}${memoryNote}${retryNote}${imageNote}${historyNote}`,
    };
    state.chat.history.push({ role: "assistant", content: data.reply });
    const statusKey = providerStatusKey(provider.id, registryModel?.id);
    state.providerStatuses[statusKey] = {
      ...(state.providerStatuses[statusKey] || {}),
      id: provider.id,
      model: registryModel ? registryModel.modelId : data.model,
      modelRegistryId: registryModel ? registryModel.id : null,
      status: "inference-ready",
      connected: true,
      authenticated: true,
      modelAvailable: true,
      inferenceReady: true,
      message: `Inference ready. ${data.provider} · ${data.model} answered the last message.`,
    };
    renderChatMessagesDom();
    updateChatConnectionDom();
    await refreshChatConversations();
  } catch (err) {
    failed = true;
    state.chat.messages.pop();
    state.chat.messages.push({
      role: "error",
      content: `Error: ${err.message}`,
      providerId: targetProviderId,
      providerLabel: targetProviderLabel,
      modelId: targetModelId,
      createdAt: new Date().toISOString(),
    });
    state.chat.history.pop();
    if (createdConversation && state.chat.activeConversationId) {
      await authFetch(`/api/conversations/${encodeURIComponent(state.chat.activeConversationId)}`, {
        method: "DELETE",
      }).catch(() => {});
      state.chat.activeConversationId = null;
      await refreshChatConversations().catch(() => {});
    }
    renderChatMessagesDom();
    await refreshInboxBadge();
  } finally {
    setChatBusy(false);
    const inputNow = document.getElementById("input");
    if (inputNow) inputNow.focus();
  }
  if (failed) {
    await runChatCheck("test");
  }
}

function bindChatEvents() {
  const providerEl = document.getElementById("provider");
  const conversationEl = document.getElementById("conversation");
  const formEl = document.getElementById("composer");
  const inputEl = document.getElementById("input");
  const newChatEl = document.getElementById("newChat");
  const deleteChatEl = document.getElementById("deleteChat");
  const testBtnEl = document.getElementById("testBtn");
  const inferBtnEl = document.getElementById("inferBtn");

  providerEl.addEventListener("change", () => {
    setSelectedProvider(providerEl.value);
    // A registry model belongs to one provider; clear it on provider change.
    state.chat.registryModelId = "";
    updateChatConnectionDom();
    renderChatMessagesDom();
    refreshChatMemoryPanel();
    void runChatCheck("test");
  });

  const registryModelEl = document.getElementById("chatRegistryModel");
  if (registryModelEl) {
    registryModelEl.addEventListener("change", () => {
      state.chat.registryModelId = registryModelEl.value || "";
      const model = selectedChatRegistryModel();
      if (model && state.providers.some((p) => p.id === model.providerId)) {
        setSelectedProvider(model.providerId);
      }
      updateChatConnectionDom();
      renderChatMessagesDom();
      refreshChatMemoryPanel();
      void runChatCheck("test");
    });
  }

  conversationEl.addEventListener("change", async () => {
    const id = conversationEl.value;
    if (!id) {
      startNewChat();
      return;
    }
    try {
      state.chat.selectedMemoryIds = [];
      refreshChatMemoryPanel();
      await fetchConversation(id);
      conversationEl.innerHTML = chatConversationOptionsHtml();
      renderChatMessagesDom();
      deleteChatEl.disabled = false;
    } catch (err) {
      toast(`Could not load conversation: ${err.message}`, "error");
    }
  });

  newChatEl.addEventListener("click", () => {
    if (state.chat.busy) return;
    startNewChat();
  });

  deleteChatEl.addEventListener("click", async () => {
    const id = state.chat.activeConversationId;
    if (!id || state.chat.busy) return;
    if (!window.confirm("Delete this saved conversation?")) return;
    try {
      await api(`/api/conversations/${encodeURIComponent(id)}`, { method: "DELETE" });
      state.chat.activeConversationId = null;
      state.chat.history = [];
      state.chat.messages = [];
      await refreshChatConversations();
      if (state.chat.conversations.length > 0) {
        await fetchConversation(state.chat.conversations[0].id);
      }
      conversationEl.innerHTML = chatConversationOptionsHtml();
      renderChatMessagesDom();
      deleteChatEl.disabled = !state.chat.activeConversationId;
      toast("Conversation deleted", "ok");
    } catch (err) {
      toast(`Could not delete conversation: ${err.message}`, "error");
    }
  });

  testBtnEl.addEventListener("click", () => void runChatCheck("test"));
  inferBtnEl.addEventListener("click", () => void runChatCheck("infer"));

  const localOnlyEl = document.getElementById("chatLocalOnly");
  if (localOnlyEl) {
    localOnlyEl.addEventListener("change", () => {
      state.chat.localOnly = localOnlyEl.checked;
      updateChatConnectionDom();
    });
  }
  const privacyEl = document.getElementById("chatPrivacyRestricted");
  if (privacyEl) {
    privacyEl.addEventListener("change", () => {
      state.chat.privacyRestricted = privacyEl.checked;
      updateChatConnectionDom();
    });
  }

  const imageInputEl = document.getElementById("chatImageInput");
  const imageChipEl = document.getElementById("chatImageChip");
  const renderImageChip = () => {
    if (!imageChipEl) return;
    const attachment = state.chat.attachment;
    if (!attachment) {
      imageChipEl.textContent = "";
      return;
    }
    const registryModel = selectedChatRegistryModel();
    const unsupported =
      registryModel && registryModel.supportsImageInput !== true
        ? " — warning: the selected model does not declare image input; the server will reject it"
        : "";
    imageChipEl.innerHTML = `${esc(attachment.fileName)} (${esc(attachment.mediaType)}) — sent only to the selected model for this message${unsupported} <button type="button" class="btn sm ghost" id="chatImageRemove">Remove</button>`;
    const removeBtn = document.getElementById("chatImageRemove");
    if (removeBtn) {
      removeBtn.addEventListener("click", () => {
        state.chat.attachment = null;
        if (imageInputEl) imageInputEl.value = "";
        renderImageChip();
      });
    }
  };
  if (imageInputEl) {
    imageInputEl.addEventListener("change", () => {
      const file = imageInputEl.files && imageInputEl.files[0];
      if (!file) return;
      if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)) {
        toast(`Unsupported image type "${file.type || "unknown"}". Use PNG, JPEG, WebP or GIF.`, "error");
        imageInputEl.value = "";
        return;
      }
      if (file.size > 6_000_000) {
        toast("Image is larger than ~6 MB; choose a smaller image.", "error");
        imageInputEl.value = "";
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        const comma = dataUrl.indexOf(",");
        state.chat.attachment = {
          fileName: file.name,
          mediaType: file.type,
          dataBase64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
        };
        renderImageChip();
      };
      reader.onerror = () => toast("Could not read the selected image file.", "error");
      reader.readAsDataURL(file);
    });
  }
  renderImageChip();

  formEl.addEventListener("submit", (e) => {
    e.preventDefault();
    void sendChatMessage();
  });

  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void sendChatMessage();
    }
  });

  deleteChatEl.disabled = !state.chat.activeConversationId;
}

// ---------------------------------------------------------------------------
// Projects + tasks
// ---------------------------------------------------------------------------

function projectOptionsHtml(selectedId) {
  return (
    `<option value="">No project</option>` +
    state.projects
      .map(
        (p) =>
          `<option value="${esc(p.id)}" ${p.id === selectedId ? "selected" : ""}>${esc(p.name)}</option>`,
      )
      .join("")
  );
}

function filteredTasks() {
  return state.tasks.filter((t) => {
    if (state.taskFilters.projectId && t.projectId !== state.taskFilters.projectId) return false;
    if (state.taskFilters.status && t.status !== state.taskFilters.status) return false;
    return true;
  });
}

function taskDisplayState(t) {
  if (t.cancelled) {
    return { label: "Cancelled", cls: "FAILED", next: "Retry resets this work to pending and runs it again." };
  }
  if (t.status === "PENDING") {
    return { label: "Pending", cls: "PENDING", next: t.clarificationStatus === "proposed" ? "Clarify the proposed contract in History before running." : "Run tree when you are ready to start." };
  }
  if (t.status === "ACTIVE") {
    const executionStatus = t.execution?.status;
    if (executionStatus === "waiting_approval") {
      return { label: "Waiting for approval", cls: "REVIEW", next: "Approve or reject the pending request in Coding Agent." };
    }
    if (executionStatus === "unknown") {
      return { label: "Unknown — needs attention", cls: "REVIEW", next: "Open the linked Coding session to confirm its real state." };
    }
    return { label: "Running", cls: "ACTIVE", next: "Watch progress in Coding Agent (Open session)." };
  }
  if (t.status === "REVIEW") {
    if (t.execution?.modelReview && t.execution.modelReview.status !== "complete") {
      return { label: "Review — reviewer inconclusive", cls: "REVIEW", next: "Request the reviewer again from History; the task stays unverified until checks and (if assigned) review pass." };
    }
    if (t.verification === "verified") {
      return { label: "Review — checks passed", cls: "REVIEW", next: "Approve & complete when satisfied, or send it back." };
    }
    if (t.verification === "failed") {
      return { label: "Review — checks failed", cls: "REVIEW", next: "Fix the work in Coding Agent and re-run checks, or Retry." };
    }
    if ((t.successChecks || []).length > 0) {
      return { label: "Review — unverified", cls: "REVIEW", next: "Run the stated checks in Coding Agent before completing." };
    }
    return { label: "Review — awaiting your decision", cls: "REVIEW", next: "Approve & complete, send it back, or retry the work." };
  }
  if (t.status === "FAILED") {
    return { label: "Failed", cls: "FAILED", next: "Retry (reset + run again) or inspect History." };
  }
  if (t.status === "COMPLETED") {
    if ((t.successChecks || []).length > 0 && t.verification !== "verified") {
      return { label: "Completed — unverified", cls: "COMPLETED", next: "Stated checks were not recorded as passed for this task." };
    }
    if ((t.successChecks || []).length > 0) {
      return { label: "Completed — verified", cls: "COMPLETED", next: "Done. Stated checks passed before completion." };
    }
    return { label: "Completed", cls: "COMPLETED", next: "Done — no further action needed." };
  }
  return { label: t.status, cls: t.status, next: "" };
}

function taskVerificationText(t) {
  const checks = t.successChecks || [];
  if (checks.length === 0) return null;
  const list = checks.join(", ");
  if (t.verification === "verified") {
    const ranAt = t.verificationDetail?.checksRanAt;
    return `Verified — ${list} passed${ranAt ? ` (${formatDate(ranAt)})` : ""}`;
  }
  if (t.verification === "failed") return `Checks failed — ${list}`;
  if (t.verification === "unverified") {
    const altered = t.verificationDetail?.alteredTestFiles;
    if (Array.isArray(altered) && altered.length > 0) return `Unverified — session altered test file(s): ${altered.join(", ")}`;
    return `Unverified — ${list} not passed yet`;
  }
  return `Checks: ${list}`;
}

function renderProjects() {
  const editing = state.editing.projectId ? state.projects.find((p) => p.id === state.editing.projectId) : null;
  const tasks = filteredTasks();
  const agentOptions = [
    `<option value="">Unassigned</option>`,
    ...state.agents.map(
      (a) =>
        `<option value="${esc(a.id)}">${esc(a.name)} (${esc(a.role)})</option>`,
    ),
  ].join("");
  const projectFilterOptions = [
    `<option value="">All projects</option>`,
    ...state.projects.map(
      (p) =>
        `<option value="${esc(p.id)}" ${p.id === state.taskFilters.projectId ? "selected" : ""}>${esc(p.name)}</option>`,
    ),
  ].join("");
  const statusFilterOptions = [
    `<option value="">All statuses</option>`,
    ...TASK_STATUSES.map(
      (s) =>
        `<option value="${s}" ${s === state.taskFilters.status ? "selected" : ""}>${s}</option>`,
    ),
  ].join("");

  viewRoot.innerHTML = `
    <div class="notice info section">
      Task lifecycle: <strong>PENDING → ACTIVE → REVIEW → COMPLETED</strong> or <strong>FAILED</strong>. Controlled task-tree execution uses your configured OpenCode runtime with server-enforced permissions; edits and shell commands still require approval in the Coding Agent view. <strong>Retry</strong> resets eligible failed/review work to pending and runs it again (manual status buttons below do not run anything). Tasks with stated success checks can only be marked completed after those checks pass — otherwise they stay <strong>unverified</strong>. No recursive agent spawning.
    </div>

    <div class="grid two-col">
      <div class="card">
        <h3 class="card-title">${editing ? "Edit project" : "New project"}</h3>
        <form id="projectForm" class="stack">
          <div class="field">
            <label for="projectName">Project name</label>
            <input id="projectName" type="text" required maxlength="120" placeholder="e.g. ZenAgentic" value="${esc(editing?.name || "")}" />
          </div>
          <div class="field">
            <label for="projectDescription">Description</label>
            <textarea id="projectDescription" rows="2" maxlength="4000" placeholder="What is this project about?">${esc(editing?.description || "")}</textarea>
          </div>
          <div class="form-actions">
            <button type="submit" class="btn primary">${editing ? "Save changes" : "Create project"}</button>
            ${editing ? `<button type="button" class="btn ghost" id="cancelProjectEdit">Cancel</button>` : ""}
          </div>
        </form>
        <div class="stack" style="margin-top: 0.85rem">
          ${
            state.projects.length === 0
              ? `<div class="empty-state"><strong>No projects yet</strong>Create your first project above.</div>`
              : state.projects
                  .map(
                    (p) => `
              <div class="item-card ${p.id === state.taskFilters.projectId ? "selected" : ""}">
                <div class="row spread">
                  <span class="item-title">${esc(p.name)}</span>
                  <span class="chip">${p.taskCount} task(s)</span>
                </div>
                <div class="item-body">${esc(p.description || "No description")}</div>
                <div class="item-meta small muted">Updated ${esc(formatDate(p.updatedAt))}</div>
                <div class="item-actions">
                  <button type="button" class="btn sm" data-edit-project="${esc(p.id)}">Rename / edit</button>
                  <button type="button" class="btn sm" data-filter-project="${esc(p.id)}">${p.id === state.taskFilters.projectId ? "Show all tasks" : "Show tasks"}</button>
                  <button type="button" class="btn sm danger" data-delete-project="${esc(p.id)}">Delete</button>
                </div>
              </div>`,
                  )
                  .join("")
          }
        </div>
      </div>

      <div class="card">
        <h3 class="card-title">New task</h3>
        <form id="taskForm" class="stack">
          <div class="field">
            <label for="taskTitle">Task title</label>
            <input id="taskTitle" type="text" required maxlength="200" placeholder="e.g. Design project schema" />
          </div>
          <div class="field">
            <label for="taskDescription">Details</label>
            <textarea id="taskDescription" rows="2" maxlength="4000" placeholder="Optional details"></textarea>
          </div>
          <div class="field">
            <label for="taskSuccessCondition">Success condition (optional)</label>
            <textarea id="taskSuccessCondition" rows="2" maxlength="2000" placeholder="e.g. npm test passes and the bug in src/math.js is fixed"></textarea>
          </div>
          <div class="row" style="flex-wrap: wrap; align-items: center">
            <span class="field-label">Success checks</span>
            <label class="check"><input type="checkbox" class="task-success-check" value="test"> npm run test</label>
            <label class="check"><input type="checkbox" class="task-success-check" value="typecheck"> npm run typecheck</label>
            <label class="check"><input type="checkbox" class="task-success-check" value="lint"> npm run lint</label>
            <label class="check"><input type="checkbox" id="taskLocalOnly"> Local only</label>
            <label class="check"><input type="checkbox" id="taskPrivacyRestricted"> Privacy restricted</label>
          </div>
          <p class="hint">Stated checks run in the workspace (fixed allowlist only) and must pass before this task can be marked completed; otherwise its outcome stays unverified.</p>
          <div class="field">
            <label for="taskPlaybook">Playbook (optional)</label>
            <select id="taskPlaybook">
              <option value="">No playbook</option>
              ${state.playbooks.map((p) => `<option value="${esc(p.id)}">${esc(p.title)} — ${esc(p.purpose.slice(0, 80))}</option>`).join("")}
            </select>
            <p class="hint" id="taskPlaybookHint">${state.playbooksConfigured ? "A clear deterministic match is suggested as you type (no model call); you can override it. A selected playbook is loaded only for this task and sent to the coding model/provider recorded in the task history." : "No playbook folder configured (set PLAYBOOK_DIR). Your personal playbooks stay outside this repository."}</p>
          </div>
          <div class="field">
            <label for="taskMcpIntegration">MCP read-only tool (optional)</label>
            <select id="taskMcpIntegration">
              <option value="">No MCP tool</option>
              ${(state.integrations || []).filter((i) => i.kind === "mcp").map((i) => `<option value="${esc(i.id)}">${esc(i.name)} (${i.enabled ? "enabled" : "disabled"})</option>`).join("")}
            </select>
            <input id="taskMcpTool" type="text" maxlength="120" placeholder="Discovered tool name, e.g. echo (run Integrations → Test first)" />
            <input id="taskMcpArgs" type="text" maxlength="4000" placeholder='Arguments as JSON object, e.g. {"text":"hello"}' />
            <button type="button" class="btn sm" id="taskMcpAdd">Add selected MCP tool</button>
            <div id="taskMcpList" class="item-meta small muted"></div>
            <p class="hint">Only tools the MCP server itself declares read-only are called, server-side, at run; results enter the task as data. Everything else stays unavailable. Check the pre-run receipt in History before running.</p>
          </div>
          <div class="form-grid">
            <div class="field">
              <label for="taskProject">Project</label>
              <select id="taskProject">${projectOptionsHtml(state.taskFilters.projectId)}</select>
            </div>
            <div class="field">
              <label for="taskAgent">Assigned agent</label>
              <select id="taskAgent">${agentOptions}</select>
            </div>
          </div>
          <p class="hint" id="taskAgentModelLine"></p>
          <p class="hint" id="taskRoutingHint"></p>
          <p class="hint" id="taskToolScopeLine"></p>
          <details>
            <summary>Advanced options (workspace, budget, context)</summary>
            <div class="form-grid">
              <div class="field">
                <label for="taskWorkspace">Workspace directory (optional)</label>
                <input id="taskWorkspace" type="text" placeholder="/path/to/repo" />
              </div>
              <div class="field">
                <label for="taskBudget">Budget limit USD (optional)</label>
                <input id="taskBudget" type="number" min="0" step="0.0001" placeholder="inherit" />
              </div>
              <div class="field">
                <label for="taskContextBudget">Context budget tokens (optional)</label>
                <input id="taskContextBudget" type="number" min="100" step="1" placeholder="inherit" />
              </div>
            </div>
          </details>
          <div class="form-actions">
            <button type="submit" class="btn primary">Create task</button>
          </div>
        </form>
      </div>
    </div>

    <div class="card section" style="margin-top: 1rem">
      <h3 class="card-title">Delegate a child task (controlled multi-agent)</h3>
      <form id="delegateForm" class="stack">
        <div class="form-grid">
          <div class="field">
            <label for="delegateParent">Parent task</label>
            <select id="delegateParent" required>
              <option value="">Choose a parent task…</option>
              ${state.tasks.map((t) => `<option value="${esc(t.id)}">${esc(t.title)} — ${esc(t.status)} (${esc(t.id.slice(0,8))})</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label for="delegateTitle">Child task title</label>
            <input id="delegateTitle" type="text" required maxlength="200" placeholder="e.g. FIX: implement approved change" />
          </div>
          <div class="field">
            <label for="delegateAgent">Child agent</label>
            <select id="delegateAgent">${agentOptions}</select>
          </div>
          <div class="field">
            <label for="delegateBudget">Budget limit USD (optional)</label>
            <input id="delegateBudget" type="number" min="0" step="0.0001" placeholder="cannot exceed parent" />
          </div>
          <div class="field">
            <label for="delegateContext">Context budget tokens (optional)</label>
            <input id="delegateContext" type="number" min="100" step="1" placeholder="cannot exceed parent" />
          </div>
          <div class="field">
            <label for="delegateDepends">Depends on task ids (comma separated, optional)</label>
            <input id="delegateDepends" type="text" placeholder="e.g. other-task-id" />
          </div>
        </div>
        <div class="field">
          <label for="delegateDescription">Details</label>
          <textarea id="delegateDescription" rows="2" maxlength="4000" placeholder="Optional details for the child task"></textarea>
        </div>
        <div class="field">
          <label for="delegateSuccessCondition">Success condition (optional)</label>
          <textarea id="delegateSuccessCondition" rows="2" maxlength="2000" placeholder="Leave empty to inherit the parent's success condition"></textarea>
        </div>
        <div class="row" style="flex-wrap: wrap; align-items: center">
          <span class="field-label">Success checks</span>
          <label class="check"><input type="checkbox" class="delegate-success-check" value="test"> npm run test</label>
          <label class="check"><input type="checkbox" class="delegate-success-check" value="typecheck"> npm run typecheck</label>
          <label class="check"><input type="checkbox" class="delegate-success-check" value="lint"> npm run lint</label>
          <label class="check"><input type="checkbox" id="delegateLocalOnly"> Local only</label>
          <label class="check"><input type="checkbox" id="delegatePrivacyRestricted"> Privacy restricted</label>
        </div>
        <p class="hint">Leave checks unticked to inherit the parent's stated checks. Privacy options can only be narrowed, never removed, for child tasks.</p>
        <div class="field">
          <label for="delegateHandoff">Handoff from parent</label>
          <textarea id="delegateHandoff" rows="2" maxlength="20000" placeholder="What the parent passes to the child (treated as untrusted data, not permission changes)"></textarea>
        </div>
        <div class="form-actions">
          <button type="submit" class="btn primary">Delegate child task</button>
          <span class="hint">Child tasks inherit the parent's project, workspace, budget/context caps (cannot exceed) and permission policy (intersection).</span>
        </div>
      </form>
    </div>

    <div class="card section" style="margin-top: 1rem">
      <div class="card-head">
        <h3 class="card-title">Tasks (${tasks.length})</h3>
        <div class="row">
          <select id="taskFilterProject" aria-label="Filter tasks by project">${projectFilterOptions}</select>
          <select id="taskFilterStatus" aria-label="Filter tasks by status">${statusFilterOptions}</select>
          <button type="button" class="btn sm" id="refreshTasksBtn">Refresh tasks</button>
        </div>
      </div>
      <div class="stack">
        ${
          tasks.length === 0
            ? `<div class="empty-state"><strong>No tasks to show</strong>Create a task or clear the filters.</div>`
            : tasks
                .map((t) => {
                  const detail = state.taskDetails[t.id];
                  const parent = t.parentTaskId ? state.tasks.find((x) => x.id === t.parentTaskId) : null;
                  const childCount = state.tasks.filter((x) => x.parentTaskId === t.id).length;
                  const display = taskDisplayState(t);
                  const verificationText = taskVerificationText(t);
                  const completionGated =
                    (t.successChecks || []).length > 0 && t.verification !== "verified";
                  const actions = (TRANSITION_ACTIONS[t.status] || [])
                    .map((a) => {
                      if (a.to === "COMPLETED" && completionGated) {
                        return `<button type="button" class="btn sm ${a.cls}" disabled title="Unverified: stated success checks have not passed yet">Approve &amp; complete</button>`;
                      }
                      return `<button type="button" class="btn sm ${a.cls}" data-task-status="${esc(t.id)}" data-to="${a.to}">${esc(a.label)}</button>`;
                    })
                    .join("");
                  const detailExtra = detail
                    ? `
                      <div class="item-meta small muted">
                        <span>Depth: ${detail.depth}</span>
                        <span>Dependencies: ${detail.dependencies && detail.dependencies.length > 0 ? esc(detail.dependencies.join(", ")) : "none"}</span>
                        <span>Children: ${detail.children && detail.children.length > 0 ? detail.children.map((c) => `${esc(c.title)} [${esc(c.status)}]`).join("; ") : "none"}</span>
                        <span>Workspace: ${esc(detail.workspace || "none")}</span>
                        <span>Session: ${esc(detail.executionSessionId || "none")}</span>
                      </div>
                      ${
                        detail.execution
                          ? `<div class="item-meta small muted">
                               <span>Coding session: ${esc(detail.execution.status)} · ${esc(detail.execution.agent)} · ${esc(detail.execution.providerId)}/${esc(detail.execution.modelId)}</span>
                               <span>Recorded tokens: ${formatTokens(detail.execution.recordedInputTokens || 0)} in / ${formatTokens(detail.execution.recordedOutputTokens || 0)} out</span>
                               <span>Recorded cost: ${detail.execution.recordedCostState === "reported" ? `$${Number(detail.execution.recordedCostUsd || 0).toFixed(4)} (reported by OpenCode)` : "unknown (none recorded)"}</span>
                               ${(detail.execution.changedFiles || []).length ? `<span>Changed files: ${esc(detail.execution.changedFiles.join(", "))}</span>` : ""}
                             </div>`
                          : ""
                      }
                      ${detail.workStages ? (() => {
                        const s = detail.workStages;
                        const stateLabel = { passed: "Passed", failed: "Failed", not_run: "Not run yet", unavailable: "Unavailable" }[s.verification.state] || s.verification.state;
                        return `
                      <div class="item-meta small muted"><span><strong>Generation:</strong> ${esc(s.generation.summary)}</span></div>
                      <div class="item-meta small muted"><span><strong>Verification — ${esc(stateLabel)}:</strong> ${esc(s.verification.summary)} Verification is separate from the agent's own claim${s.verification.checks.checksRanAt ? ` (checks ran ${esc(formatDate(s.verification.checks.checksRanAt))})` : ""}.</span></div>
                      <div class="item-meta small muted"><span><strong>Improvement:</strong> ${esc(s.improvement.summary)}</span></div>`;
                      })() : ""}
                      ${
                        detail.status === "ACTIVE"
                          ? `<div class="item-meta small muted"><span>Cancel stops the running work. Back to pending only changes the task state.</span></div>`
                          : ""
                      }
                      ${
                        detail.verificationDetail && (detail.successChecks || []).length > 0
                          ? `<div class="item-meta small muted"><span>Checks: ${detail.verificationDetail.checks.map((c) => `${esc(c.script)}=${esc(c.status)}`).join(", ")}${detail.verificationDetail.checksRanAt ? ` · ran ${esc(formatDate(detail.verificationDetail.checksRanAt))}` : ""}</span></div>`
                          : ""
                      }
                      ${
                        detail.clarificationStatus === "proposed"
                          ? `<div class="item-meta"><strong>Clarify before run</strong> <span class="muted">(proposed contract — not yet approved; execution is blocked)</span></div>
                      <div class="item-meta small muted"><span>Goal: ${esc(detail.title)}; Success condition: ${esc(detail.successCondition || "(none stated)")}; Checks: ${detail.successChecks && detail.successChecks.length > 0 ? esc(detail.successChecks.join(", ")) : "(none stated)"}</span></div>
                      <div class="item-meta small muted"><span>${esc(detail.clarificationQuestion || "")}</span></div>
                      <div class="field">
                        <label for="clarificationSuccess-${esc(t.id)}">Corrected success condition (optional)</label>
                        <input id="clarificationSuccess-${esc(t.id)}" type="text" maxlength="2000" value="${esc(detail.successCondition || "")}" />
                      </div>
                      <div class="field">
                        <label for="clarificationAnswer-${esc(t.id)}">Your answer</label>
                        <textarea id="clarificationAnswer-${esc(t.id)}" maxlength="2000" rows="2" placeholder="Confirm as proposed, or describe what done looks like"></textarea>
                      </div>
                      <div class="item-actions">
                        <button type="button" class="btn sm primary" data-clarification-approve="${esc(t.id)}">Approve contract</button>
                      </div>`
                          : ""
                      }
                      ${detail.execution?.modelReview ? `<div class="item-meta"><span>Reviewer: ${esc(detail.execution.modelReview.status)} — policy ${esc(detail.execution.modelReview.policyName || "")} · ${esc(detail.execution.modelReview.providerId || "")}/${esc(detail.execution.modelReview.modelId || "")}${Array.isArray(detail.execution.modelReview.issues) && detail.execution.modelReview.issues.length > 0 ? ` · ${detail.execution.modelReview.issues.length} issue(s)` : ""}${detail.execution.modelReview.summary ? ` — ${esc(detail.execution.modelReview.summary)}` : ""}${detail.execution.modelReview.error ? ` — ${esc(detail.execution.modelReview.error)}` : ""}</span></div>
                      ${Array.isArray(detail.execution.modelReview.issues) && detail.execution.modelReview.issues.length > 0 ? `<ul class="history-list">${detail.execution.modelReview.issues.map((i) => `<li><span>${esc(i.severity || "medium")}: ${esc(i.description || "")}</span><span>${esc(i.evidence || "")}</span></li>`).join("")}</ul>` : ""}` : ""}
                      ${detail.executionSessionId ? `<div class="item-actions"><button type="button" class="btn sm" data-task-review="${esc(t.id)}">Request reviewer</button></div>` : ""}
                      ${detail.contextReceipt ? (() => {
                        const r = detail.contextReceipt;
                        const money = (v) => (v === null || v === undefined ? "none configured" : `$${Number(v).toFixed(4)}`);
                        return `
                      <details class="context-receipt">
                        <summary>Pre-run context receipt — ${r.model ? esc(`${r.model.providerId}/${r.model.modelId}`) : "no model configured"} · ceiling ${esc(money(r.cost.effectiveCeilingUsd))}</summary>
                        <div class="item-meta small muted"><span>Model: ${r.model ? esc(`${r.model.providerId}/${r.model.modelId}`) : "none configured"} — ${esc(r.model ? r.model.state : "no agent model configured; live default chosen at run")}</span></div>
                        <div class="item-meta small muted"><span>Agent: ${r.agent ? esc(`${r.agent.name} (${r.agent.runtime})`) : "unassigned — execution needs an agent with an OpenCode runtime"}</span></div>
                        <div class="item-meta small muted"><span>Playbook: ${r.playbook ? esc(`${r.playbook.selected} — ${r.playbook.state}; ${r.playbook.toolboxFiles.length} toolbox file(s)`) : "none selected"}</span></div>
                        <div class="item-meta small muted"><span>Memory: ${r.memory ? `${r.memory.memories.length} note(s) would be included — ${esc(r.memory.state)}` : "no agent configured"}</span></div>
                        <div class="item-meta small muted"><span>MCP tools: ${r.mcp && r.mcp.calls.length > 0 ? esc(r.mcp.calls.map((c) => `${c.server}/${c.tool}`).join(", ")) + ` — ${esc(r.mcp.state)}` : "none selected (unavailable by default)"}</span></div>
                        <div class="item-meta small muted"><span>Workspace: ${esc(r.workspace.resolved || r.workspace.configured || "not configured")} — ${esc(r.workspace.state)}</span></div>
                        <div class="item-meta small muted"><span>Tools: ${r.tools ? `${r.tools.deniedTools.length} denied — ${esc(r.tools.state)}` : "no agent configured"}</span></div>
                        <div class="item-meta small muted"><span>Privacy: ${[r.privacy.localOnly ? "local-only" : null, r.privacy.privacyRestricted ? "privacy-restricted" : null, r.privacy.effectiveMemoryAccess ? `memory access ${r.privacy.effectiveMemoryAccess}` : null].filter(Boolean).join("; ") || "no restrictions stated"} — ${esc(r.privacy.state)}</span></div>
                        <div class="item-meta small muted"><span>Cost ceiling: ${esc(money(r.cost.effectiveCeilingUsd))} effective (${r.cost.caps.map((c) => `${esc(c.source)} ${esc(money(c.usd))}`).join(", ") || "no per-task caps"}; global spending limit ${esc(money(r.cost.globalSpendingLimitUsd))}) — ${esc(r.cost.state)}</span></div>
                        <div class="item-meta small muted"><span>Estimated cost: ${r.estimate && r.estimate.usd !== null && r.estimate.usd !== undefined ? `~$${Number(r.estimate.usd).toFixed(4)} (${esc(r.estimate.basis)}; ${esc(r.estimate.state)})` : `unknown (${esc(r.estimate ? r.estimate.basis : "no usable pricing")})`}</span></div>
                        ${r.estimate && r.estimate.exceedsCeiling ? `<div class="item-meta"><span class="danger-text">Warning: the estimate exceeds the configured ceiling — execution will be blocked unless the limit is raised.</span></div>` : ""}
                        <details>
                          <summary>Receipt details</summary>
                          ${r.playbook && (r.playbook.toolboxFiles.length > 0 || r.playbook.skippedToolboxRefs.length > 0) ? `<div class="item-meta small muted"><span>Toolbox files: ${esc(r.playbook.toolboxFiles.join(", ") || "none loaded")}${r.playbook.skippedToolboxRefs.length ? `; skipped: ${esc(r.playbook.skippedToolboxRefs.join(", "))}` : ""}</span></div>` : ""}
                          ${r.memory && r.memory.memories.length > 0 ? `<ul class="history-list">${r.memory.memories.map((m) => `<li><span>${esc(m.title)}</span><span>${esc(m.visibility)} — ${esc(m.reason)}</span></li>`).join("")}</ul>` : ""}
                          ${r.memory ? `<div class="item-meta small muted"><span>Memory skipped at preview: ${r.memory.irrelevantSkipped} irrelevant, ${r.memory.skippedForBudget} over context budget</span></div>` : ""}
                          ${r.tools ? `<div class="item-meta small muted"><span>Denied tools: ${esc(r.tools.deniedTools.join(", ") || "none")}</span></div><div class="item-meta small muted"><span>Tool policy: ${esc(Object.entries(r.tools.policy).map(([name, effect]) => `${name}=${effect}`).join(", ") || "none")}</span></div>` : ""}
                          ${r.model && r.model.configuredProviderLocationClass ? `<div class="item-meta small muted"><span>Configured provider location class: ${esc(r.model.configuredProviderLocationClass)} (live destination checked at run)</span></div>` : ""}
                        </details>
                      </details>`;
                      })() : ""}
                      ${(() => {
                        const proposal = state.taskProposals[t.id]?.proposal;
                        if (!proposal) return "";
                        if (proposal.status !== "pending") {
                          return `<div class="item-meta small muted"><span>Playbook proposal (${esc(proposal.rule)}): ${esc(proposal.status)}</span>${proposal.status === "approved" ? ` <button type="button" class="btn sm" data-proposal-rollback="${esc(proposal.id)}" data-proposal-task="${esc(t.id)}">Roll back saved change</button>` : ""}</div>`;
                        }
                        return `
                      <div class="item-meta"><strong>Playbook improvement proposal</strong> <span class="muted">(${esc(proposal.rule)}) — not saved unless you approve</span></div>
                      ${proposal.evaluation ? `<div class="item-meta small muted"><span>Evaluation (${esc(proposal.evaluation.verdict)}): ${esc(proposal.evaluation.summary)}</span></div>` : ""}
                      <div class="item-meta small muted"><span>Evidence: ${esc((proposal.evidence || []).join("; "))}</span></div>
                      <div class="item-meta small muted"><span>${esc(proposal.rationale)}</span></div>
                      <details open><summary>Proposed diff</summary><pre>${esc(proposal.diff)}</pre></details>
                      <div class="item-actions">
                        <button type="button" class="btn sm primary" data-proposal-approve="${esc(proposal.id)}" data-proposal-task="${esc(t.id)}">Approve &amp; save</button>
                        <button type="button" class="btn sm" data-proposal-reject="${esc(proposal.id)}" data-proposal-task="${esc(t.id)}">Reject</button>
                      </div>
                      <div class="field">
                        <label for="proposalLine-${esc(proposal.id)}">Revise proposed line</label>
                        <input id="proposalLine-${esc(proposal.id)}" type="text" maxlength="500" value="${esc(proposal.proposedLine)}" />
                        <button type="button" class="btn sm" data-proposal-revise="${esc(proposal.id)}" data-proposal-task="${esc(t.id)}">Save revision</button>
                      </div>`;
                      })()}
                      <div class="item-meta small muted"><span>History:</span></div>
                      <ul class="history-list">${detail.history
                        .map(
                          (h) =>
                            `<li><span class="hist-type">${esc(h.type)}</span><span>${esc(h.message)}</span><span>${esc(formatDate(h.createdAt))}</span></li>`,
                        )
                        .join("")}</ul>`
                    : "";
                  return `
                <div class="item-card">
                  <div class="row spread">
                    <span class="item-title">${esc(t.title)}</span>
                    <div class="row">
                      <span class="chip ${esc(display.cls)}">${esc(display.label)}</span>
                    </div>
                  </div>
                  ${t.description ? `<div class="item-body">${esc(t.description)}</div>` : ""}
                  ${t.successCondition ? `<div class="item-body"><strong>Success:</strong> ${esc(t.successCondition)}</div>` : ""}
                  <div class="item-meta small muted">
                    <span>Project: ${esc(t.projectName || "none")}</span>
                    <span>Agent: ${esc(t.agentName || "unassigned")}</span>
                    ${t.execution ? `<span>Model: ${esc(t.execution.providerId)}/${esc(t.execution.modelId)}</span>` : ""}
                    <span>Playbook: ${esc(t.playbookTitle || "none")}</span>
                    <span>Parent: ${esc(parent ? parent.title : t.parentTaskId ? t.parentTaskId.slice(0, 8) : "none")}</span>
                    <span>Children: ${childCount}</span>
                    ${t.budgetLimitUsd !== null && t.budgetLimitUsd !== undefined ? `<span>Budget: $${Number(t.budgetLimitUsd).toFixed(4)}</span>` : ""}
                    ${t.localOnly ? `<span>Local only</span>` : ""}
                    ${t.privacyRestricted ? `<span>Privacy restricted</span>` : ""}
                    <span>Updated ${esc(formatDate(t.updatedAt))}</span>
                  </div>
                  ${verificationText ? `<div class="item-meta"><span class="${t.verification === "verified" ? "status inference-ready" : t.verification === "failed" ? "danger-text" : "muted"}">${esc(verificationText)}</span></div>` : ""}
                  ${display.next ? `<div class="item-meta"><span><strong>Next:</strong> ${esc(display.next)}</span></div>` : ""}
                  ${t.handoff ? `<div class="item-body">Handoff: ${esc(t.handoff)}</div>` : ""}
                  ${t.result ? `<div class="item-body"><strong>Result:</strong> ${esc(t.result.slice(0, 1200))}</div>` : ""}
                  ${t.error ? `<div class="item-meta"><span class="danger-text">Error: ${esc(t.error)}</span></div>` : ""}
                  <div class="item-actions">
                    ${actions}
                    ${t.status === "FAILED" || t.status === "REVIEW" ? `<button type="button" class="btn sm primary" data-retry-task="${esc(t.id)}">Retry (reset + run)</button>` : ""}
                    ${t.status !== "ACTIVE" ? `<button type="button" class="btn sm primary" data-execute-task="${esc(t.id)}">Run tree</button>` : ""}
                    ${t.executionSessionId ? `<button type="button" class="btn sm" data-open-coding-session="${esc(t.executionSessionId)}">Open session</button>` : ""}
                    ${t.status !== "COMPLETED" ? `<button type="button" class="btn sm danger" data-cancel-task="${esc(t.id)}">Cancel</button>` : ""}
                    <button type="button" class="btn sm ghost" data-task-history="${esc(t.id)}">${detail ? "Hide history" : "History"}</button>
                    <button type="button" class="btn sm danger" data-delete-task="${esc(t.id)}">Delete</button>
                  </div>
                  ${detailExtra}
                </div>`;
                })
                .join("")
        }
      </div>
    </div>
  `;

  bindProjectsEvents();
  scheduleTaskPolling();
}

function stopTaskPolling() {
  if (state.taskPollTimer) {
    window.clearTimeout(state.taskPollTimer);
    state.taskPollTimer = null;
  }
}

function scheduleTaskPolling() {
  stopTaskPolling();
  if (state.view !== "projects") return;
  if (!state.tasks.some((t) => t.status === "ACTIVE")) return;
  state.taskPollTimer = window.setTimeout(async () => {
    state.taskPollTimer = null;
    if (state.view !== "projects") return;
    try {
      await loadViewData("projects");
      if (state.view === "projects") renderProjects();
    } catch {
      /* ignore transient polling errors */
    }
    scheduleTaskPolling();
  }, 1500);
}

function bindProjectsEvents() {
  const projectForm = document.getElementById("projectForm");
  projectForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("projectName").value.trim();
    const description = document.getElementById("projectDescription").value.trim();
    try {
      if (state.editing.projectId) {
        await api(`/api/projects/${encodeURIComponent(state.editing.projectId)}`, {
          method: "PATCH",
          body: { name, description },
        });
        state.editing.projectId = null;
        toast("Project updated", "ok");
      } else {
        await api("/api/projects", { method: "POST", body: { name, description } });
        toast("Project created", "ok");
      }
      await reloadCurrentView();
    } catch (err) {
      toast(err.message, "error");
    }
  });
  const cancelEdit = document.getElementById("cancelProjectEdit");
  if (cancelEdit) {
    cancelEdit.addEventListener("click", () => {
      state.editing.projectId = null;
      renderProjects();
    });
  }

  document.querySelectorAll("[data-edit-project]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.editing.projectId = btn.getAttribute("data-edit-project");
      renderProjects();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });
  document.querySelectorAll("[data-filter-project]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-filter-project");
      state.taskFilters.projectId = state.taskFilters.projectId === id ? "" : id;
      renderProjects();
    });
  });
  document.querySelectorAll("[data-delete-project]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-delete-project");
      if (!window.confirm("Delete this project? Its tasks will also be deleted.")) return;
      try {
        await api(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (state.editing.projectId === id) state.editing.projectId = null;
        if (state.taskFilters.projectId === id) state.taskFilters.projectId = "";
        toast("Project deleted", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  let routingHintCacheKey = "";
  const updateTaskAgentLines = () => {
    const modelLine = document.getElementById("taskAgentModelLine");
    const routingHint = document.getElementById("taskRoutingHint");
    const toolLine = document.getElementById("taskToolScopeLine");
    const agentSelect = document.getElementById("taskAgent");
    const agent = agentSelect ? state.agents.find((a) => a.id === agentSelect.value) : null;
    // Advisory only: recorded-evidence recommendation for this project,
    // shown only when a model has >=3 measured outcomes. It never changes
    // the agent/model selection — assign it yourself if you agree.
    if (routingHint) {
      const projectSelect = document.getElementById("taskProject");
      const cacheKey = `${agent?.id || ""}|${projectSelect?.value || ""}`;
      if (cacheKey !== routingHintCacheKey) {
        routingHintCacheKey = cacheKey;
        routingHint.textContent = "";
        if (agent) {
          const qs = new URLSearchParams({ taskType: "coding" });
          if (projectSelect?.value) qs.set("projectId", projectSelect.value);
          api(`/api/routing/recommendations?${qs.toString()}`)
            .then((data) => {
              if (document.getElementById("taskRoutingHint") !== routingHint) return;
              if (routingHintCacheKey !== cacheKey) return;
              const rec = data?.recommended;
              if (data?.state === "recommendation" && rec) {
                const lat =
                  rec.usageAvgLatencyMs !== null && rec.usageAvgLatencyMs !== undefined
                    ? ` · avg latency ${Math.round(rec.usageAvgLatencyMs)}ms (chat/review usage)`
                    : "";
                routingHint.textContent = `Recorded evidence (${rec.measuredOutcomes} measured outcomes): ${rec.label} (${rec.providerId}/${rec.modelId}) passed ${rec.verifiedPass}/${rec.measuredOutcomes} measured checks${lat}. Advisory only — not applied unless you assign that model to the agent/routing rule.`;
              }
            })
            .catch(() => {
              /* advisory hint is optional; failures stay silent */
            });
        }
      }
    }
    if (modelLine) {
      if (!agent) {
        modelLine.textContent =
          "Coding model: chosen when the task runs; the actual model and cost are recorded in the task History.";
      } else {
        const sourceText =
          agent.modelSource === "override"
            ? "set on this agent"
            : agent.modelSource === "registry"
              ? "assigned in the model registry"
              : "provider default; live availability is checked when the task runs";
        modelLine.textContent = `Coding model: ${agent.effectiveProviderId || "provider"}/${agent.effectiveModel || "default"} (${sourceText}).`;
      }
    }
    if (toolLine) {
      const entries = agent ? Object.entries(agent.toolPermissions || {}) : [];
      const defaults =
        "Defaults: reading/searching allowed, edits and shell ask first, other tools off.";
      if (!agent || entries.length === 0) {
        toolLine.textContent = `Tools: ${defaults}`;
      } else {
        const effectWord = (effect) => (effect === "allow" ? "allowed" : effect === "ask" ? "asks first" : "off");
        toolLine.textContent = `Tools: ${entries.map(([name, effect]) => `${name} ${effectWord(effect)}`).join(", ")}. ${defaults}`;
      }
    }
  };
  const taskAgentSelect = document.getElementById("taskAgent");
  if (taskAgentSelect) {
    taskAgentSelect.addEventListener("change", updateTaskAgentLines);
    updateTaskAgentLines();
  }
  const taskProjectSelect = document.getElementById("taskProject");
  if (taskProjectSelect) {
    taskProjectSelect.addEventListener("change", updateTaskAgentLines);
  }

  const taskForm = document.getElementById("taskForm");
  taskForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = document.getElementById("taskTitle").value.trim();
    const description = document.getElementById("taskDescription").value.trim();
    const projectId = document.getElementById("taskProject").value || null;
    const agentId = document.getElementById("taskAgent").value || null;
    const workspace = document.getElementById("taskWorkspace").value.trim() || null;
    const budgetRaw = document.getElementById("taskBudget").value.trim();
    const contextRaw = document.getElementById("taskContextBudget").value.trim();
    try {
      await api("/api/tasks", {
        method: "POST",
        body: {
          title,
          description,
          successCondition: document.getElementById("taskSuccessCondition").value.trim(),
          playbookId: document.getElementById("taskPlaybook").value || null,
          successChecks: [...document.querySelectorAll(".task-success-check:checked")].map((el) => el.value),
          ...(document.getElementById("taskLocalOnly").checked ? { localOnly: true } : {}),
          ...(document.getElementById("taskPrivacyRestricted").checked ? { privacyRestricted: true } : {}),
          ...(state.taskMcpSelections.length > 0 ? { mcpToolCalls: state.taskMcpSelections } : {}),
          projectId,
          agentId,
          workspace,
          budgetLimitUsd: budgetRaw === "" ? null : Number(budgetRaw),
          contextBudget: contextRaw === "" ? null : Number(contextRaw),
        },
      });
      toast("Task created", "ok");
      state.taskMcpSelections = [];
      await reloadCurrentView();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  // MCP selection: user picks integration + tool + JSON arguments for this
  // task only. Read-only eligibility is enforced at run, not by this list.
  const renderTaskMcpList = () => {
    const listEl = document.getElementById("taskMcpList");
    if (!listEl) return;
    listEl.innerHTML = state.taskMcpSelections.length > 0
      ? `Selected: ${state.taskMcpSelections.map((s, idx) => `${esc(s.integrationId)}/${esc(s.tool)} <button type="button" class="btn sm ghost" data-mcp-remove="${idx}">Remove</button>`).join("; ")}`
      : "";
    listEl.querySelectorAll("[data-mcp-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.taskMcpSelections.splice(Number(btn.getAttribute("data-mcp-remove")), 1);
        renderTaskMcpList();
      });
    });
  };
  renderTaskMcpList();
  document.getElementById("taskMcpAdd")?.addEventListener("click", () => {
    const integrationId = document.getElementById("taskMcpIntegration")?.value || "";
    const tool = document.getElementById("taskMcpTool")?.value.trim() || "";
    const argsRaw = document.getElementById("taskMcpArgs")?.value.trim() || "";
    if (!integrationId || !tool) {
      toast("Choose an MCP integration and type a discovered tool name first", "error");
      return;
    }
    if (state.taskMcpSelections.length >= 5) {
      toast("At most 5 MCP tools per task", "error");
      return;
    }
    let args = {};
    if (argsRaw) {
      try {
        args = JSON.parse(argsRaw);
      } catch {
        toast("MCP arguments must be a JSON object", "error");
        return;
      }
      if (!args || typeof args !== "object" || Array.isArray(args)) {
        toast("MCP arguments must be a JSON object", "error");
        return;
      }
    }
    state.taskMcpSelections.push({ integrationId, tool, arguments: args });
    renderTaskMcpList();
  });

  // Playbook suggestion: deterministic (no model call). A clear match is
  // pre-selected but stays overridable; an ambiguous match selects nothing
  // and asks the user to choose instead of guessing.
  const playbookSelect = document.getElementById("taskPlaybook");
  const playbookHint = document.getElementById("taskPlaybookHint");
  if (playbookSelect && playbookHint && state.playbooksConfigured) {
    let userChosePlaybook = false;
    playbookSelect.addEventListener("change", () => {
      userChosePlaybook = true;
    });
    let suggestTimer = null;
    const refreshPlaybookSuggestion = () => {
      clearTimeout(suggestTimer);
      suggestTimer = setTimeout(async () => {
        if (userChosePlaybook) return;
        const params = new URLSearchParams({
          title: document.getElementById("taskTitle").value,
          description: document.getElementById("taskDescription").value,
          successCondition: document.getElementById("taskSuccessCondition").value,
        });
        try {
          const data = await api(`/api/playbooks/suggest?${params.toString()}`);
          const suggestion = data.suggestion || { state: "none", candidates: [] };
          if (suggestion.state === "matched" && suggestion.playbookId) {
            playbookSelect.value = suggestion.playbookId;
            const title = suggestion.candidates[0]?.title || suggestion.playbookId;
            playbookHint.textContent = `Suggested playbook: ${title} (change it anytime, or choose No playbook). It will be loaded only for this task and sent to the coding model/provider recorded in the task history.`;
          } else if (suggestion.state === "ambiguous") {
            const names = (suggestion.candidates || []).map((c) => c.title).join(", ");
            playbookHint.textContent = `Ambiguous match (${names}) — please choose a playbook or No playbook; nothing was selected for you.`;
          } else {
            playbookHint.textContent = "No matching playbook. Choose one above or No playbook.";
          }
        } catch {
          /* suggestion is advisory only; manual selection still works */
        }
      }, 400);
    };
    for (const fieldId of ["taskTitle", "taskDescription", "taskSuccessCondition"]) {
      document.getElementById(fieldId).addEventListener("input", refreshPlaybookSuggestion);
    }
  }

  const delegateForm = document.getElementById("delegateForm");
  delegateForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const parentId = document.getElementById("delegateParent").value;
    if (!parentId) {
      toast("Choose a parent task first", "error");
      return;
    }
    const budgetRaw = document.getElementById("delegateBudget").value.trim();
    const contextRaw = document.getElementById("delegateContext").value.trim();
    const dependsRaw = document.getElementById("delegateDepends").value.trim();
    try {
      await api(`/api/tasks/${encodeURIComponent(parentId)}/delegate`, {
        method: "POST",
        body: {
          title: document.getElementById("delegateTitle").value.trim(),
          description: document.getElementById("delegateDescription").value.trim(),
          successCondition: document.getElementById("delegateSuccessCondition").value.trim(),
          ...(() => {
            const checks = [...document.querySelectorAll(".delegate-success-check:checked")].map((el) => el.value);
            return checks.length > 0 ? { successChecks: checks } : {};
          })(),
          ...(document.getElementById("delegateLocalOnly").checked ? { localOnly: true } : {}),
          ...(document.getElementById("delegatePrivacyRestricted").checked ? { privacyRestricted: true } : {}),
          agentId: document.getElementById("delegateAgent").value || null,
          handoff: document.getElementById("delegateHandoff").value.trim(),
          budgetLimitUsd: budgetRaw === "" ? null : Number(budgetRaw),
          contextBudget: contextRaw === "" ? null : Number(contextRaw),
          dependsOn: dependsRaw === "" ? [] : readTags(dependsRaw),
        },
      });
      toast("Child task delegated", "ok");
      await reloadCurrentView();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  const refreshTasksBtn = document.getElementById("refreshTasksBtn");
  if (refreshTasksBtn) {
    refreshTasksBtn.addEventListener("click", () => void reloadCurrentView());
  }

  document.getElementById("taskFilterProject").addEventListener("change", (e) => {
    state.taskFilters.projectId = e.target.value;
    renderProjects();
  });
  document.getElementById("taskFilterStatus").addEventListener("change", (e) => {
    state.taskFilters.status = e.target.value;
    renderProjects();
  });

  document.querySelectorAll("[data-execute-task]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-execute-task");
      try {
        const res = await api(`/api/tasks/${encodeURIComponent(id)}/execute`, { method: "POST" });
        toast(res.message || "Task tree started", "ok");
        await reloadCurrentView();
        scheduleTaskPolling();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  document.querySelectorAll("[data-retry-task]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-retry-task");
      if (!window.confirm("Retry this task? Eligible failed/review work will be reset to pending and run again. This can spend model credits.")) return;
      try {
        const res = await api(`/api/tasks/${encodeURIComponent(id)}/retry`, { method: "POST" });
        if (!res.reset) {
          toast("Nothing eligible to retry on this task", "error");
          await reloadCurrentView();
          return;
        }
        delete state.taskDetails[id];
        toast(`Reset ${res.reset} task(s) for retry — starting again…`, "ok");
        try {
          const started = await api(`/api/tasks/${encodeURIComponent(id)}/execute`, { method: "POST" });
          toast(started.message || "Task tree started", "ok");
        } catch (err) {
          toast(`Retry reset done, but restart failed: ${err.message}. The task is pending — fix the cause, then use Run tree.`, "error");
        }
        await reloadCurrentView();
        scheduleTaskPolling();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  document.querySelectorAll("[data-cancel-task]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-cancel-task");
      if (!window.confirm("Cancel this task and all of its child tasks?")) return;
      try {
        const res = await api(`/api/tasks/${encodeURIComponent(id)}/cancel`, {
          method: "POST",
          body: { reason: "Cancelled from Mission Control" },
        });
        toast(`Cancelled ${res.cancelled} task(s)`, "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  document.querySelectorAll("[data-open-coding-session]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-open-coding-session");
      state.coding.activeSessionId = id;
      state.coding.detail = null;
      state.coding.initialized = true;
      await navigate("coding");
    });
  });

  document.querySelectorAll("[data-task-status]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-task-status");
      const to = btn.getAttribute("data-to");
      try {
        await api(`/api/tasks/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: { status: to },
        });
        delete state.taskDetails[id];
        toast(`Task status updated to ${to}`, "ok");
        await reloadCurrentView();
        await refreshInboxBadge();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  document.querySelectorAll("[data-task-history]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-task-history");
      try {
        if (state.taskDetails[id]) {
          delete state.taskDetails[id];
          delete state.taskProposals[id];
        } else {
          state.taskDetails[id] = await api(`/api/tasks/${encodeURIComponent(id)}`);
          try {
            state.taskProposals[id] = await api(`/api/tasks/${encodeURIComponent(id)}/playbook-proposal`);
          } catch {
            state.taskProposals[id] = null;
          }
        }
        renderProjects();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  const refreshTaskProposal = async (taskId) => {
    try {
      state.taskProposals[taskId] = await api(`/api/tasks/${encodeURIComponent(taskId)}/playbook-proposal`);
    } catch {
      state.taskProposals[taskId] = null;
    }
    renderProjects();
  };
  document.querySelectorAll("[data-proposal-approve]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-proposal-approve");
      const taskId = btn.getAttribute("data-proposal-task");
      try {
        await api(`/api/playbooks/proposals/${encodeURIComponent(id)}/approve`, { method: "POST" });
        toast("Playbook saved and verified", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
      await refreshTaskProposal(taskId);
    });
  });
  document.querySelectorAll("[data-proposal-reject]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-proposal-reject");
      const taskId = btn.getAttribute("data-proposal-task");
      try {
        await api(`/api/playbooks/proposals/${encodeURIComponent(id)}/reject`, { method: "POST" });
        toast("Proposal rejected — playbook unchanged", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
      await refreshTaskProposal(taskId);
    });
  });
  document.querySelectorAll("[data-proposal-rollback]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-proposal-rollback");
      const taskId = btn.getAttribute("data-proposal-task");
      try {
        await api(`/api/playbooks/proposals/${encodeURIComponent(id)}/rollback`, { method: "POST" });
        toast("Playbook change rolled back and verified", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
      await refreshTaskProposal(taskId);
    });
  });
  document.querySelectorAll("[data-proposal-revise]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-proposal-revise");
      const taskId = btn.getAttribute("data-proposal-task");
      const input = document.getElementById(`proposalLine-${id}`);
      try {
        await api(`/api/playbooks/proposals/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: { line: input ? input.value.trim() : "" },
        });
        toast("Revision saved (still not applied)", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
      await refreshTaskProposal(taskId);
    });
  });

  document.querySelectorAll("[data-clarification-approve]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-clarification-approve");
      const answerEl = document.getElementById(`clarificationAnswer-${id}`);
      const successEl = document.getElementById(`clarificationSuccess-${id}`);
      const answer = answerEl ? answerEl.value.trim() : "";
      const success = successEl ? successEl.value.trim() : "";
      try {
        await api(`/api/tasks/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: {
            clarificationAnswer: answer || "Confirmed as proposed",
            ...(success ? { successCondition: success } : {}),
          },
        });
        toast("Contract approved — task can now run", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
      await reloadCurrentView();
    });
  });

  document.querySelectorAll("[data-task-review]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-task-review");
      try {
        const res = await api(`/api/tasks/${encodeURIComponent(id)}/model-review`, { method: "POST" });
        const mr = res.review?.modelReview;
        if (res.ok && mr && (mr.issues || []).length === 0) {
          toast("Reviewer passed with no issues — deterministic checks remain authoritative", "ok");
        } else if (res.ok) {
          toast(`Reviewer reported ${(mr?.issues || []).length} issue(s) — see History`, "error");
        } else {
          toast("Reviewer verdict inconclusive — see History", "error");
        }
      } catch (err) {
        toast(err.message, "error");
      }
      await reloadCurrentView();
    });
  });

  document.querySelectorAll("[data-delete-task]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-delete-task");
      if (!window.confirm("Delete this task?")) return;
      try {
        await api(`/api/tasks/${encodeURIComponent(id)}`, { method: "DELETE" });
        delete state.taskDetails[id];
        toast("Task deleted", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

function agentModelLine(a) {
  const source =
    a.modelSource === "override"
      ? "explicit override"
      : a.modelSource === "registry"
        ? "registry assignment"
        : "provider default";
  const read = a.modelReadiness || {};
  const parts = [];
  if (a.registryModel && a.modelSource !== "registry") {
    parts.push(`saved registry model: ${a.registryModel.label} (${a.registryModel.providerId}/${a.registryModel.modelId}, inactive while override is set)`);
  }
  const openCodeSelected =
    a.effectiveProviderId === "opencode" &&
    (!a.runtime || a.runtime.kind === "opencode");
  if (openCodeSelected) {
    parts.push("OpenCode live model availability is checked when the task executes");
  } else if (read.registryModelId || read.providerKnown) {
    if (read.registryModelId) {
      parts.push(
        `model ${read.modelEnabled ? "enabled" : read.modelEnabled === false ? "disabled" : "unknown"}`,
        `provider ${read.providerKnown ? (read.providerEnabled ? "enabled" : "disabled") : "unknown"}`,
        `provider configured: ${read.providerConfigured ? "yes" : read.providerConfigured === false ? "no" : "unknown"}`,
        `verified chat: ${read.verifiedChat ? "yes" : "no"}`,
      );
    } else {
      parts.push(
        `provider configured: ${read.providerConfigured ? "yes" : read.providerConfigured === false ? "no" : "unknown"}`,
      );
    }
  } else if (!read.providerKnown) {
    parts.push("provider not in the ZenAgentic provider registry; availability is checked at execution");
  }
  if (a.runtime && a.runtime.kind !== "opencode") {
    parts.push("this runtime is configuration-only; only OpenCode executes tasks");
  }
  return `${esc(a.effectiveModel || "provider default")} (${esc(source)})${a.registryModel && a.modelSource === "registry" ? ` · registry: ${esc(a.registryModel.label)}` : ""}${parts.length ? `<div class="small muted">${esc(parts.join(" · "))}</div>` : ""}`;
}

function renderAgents() {
  const editing = state.editing.agentId ? state.agents.find((a) => a.id === state.editing.agentId) : null;
  const selectedProviderId = editing?.providerId || state.selectedProviderId;
  const providerOptions = [
    ...state.providers.map(
      (p) =>
        `<option value="${esc(p.id)}" ${p.id === selectedProviderId ? "selected" : ""}>${esc(p.label)} (${esc(p.model)})</option>`,
    ),
    `<option value="opencode" ${selectedProviderId === "opencode" ? "selected" : ""}>OpenCode runtime model (use model override for OpenCode model id)</option>`,
  ].join("");
  const roleOptions = AGENT_ROLES.map(
    (r) => `<option value="${r}" ${r === editing?.role ? "selected" : ""}>${r[0].toUpperCase() + r.slice(1)}</option>`,
  ).join("");
  const registryModelOptions = [
    `<option value="">None (use provider + override below)</option>`,
    ...(state.registryModels || [])
      .filter((m) => m.enabled || m.id === editing?.modelRegistryId)
      .map(
        (m) =>
          `<option value="${esc(m.id)}" ${m.id === editing?.modelRegistryId ? "selected" : ""}>${esc(m.label)} (${esc(m.providerId)}/${esc(m.modelId)})${m.enabled ? "" : " (disabled)"}</option>`,
      ),
  ].join("");
  const runtimeOptions = [
    `<option value="">Default (runtime-opencode)</option>`,
    ...(state.runtimes || []).map(
      (r) =>
        `<option value="${esc(r.id)}" ${r.id === editing?.runtimeId ? "selected" : ""}>${esc(r.name)} (${esc(r.kind)})</option>`,
    ),
  ].join("");
  const verificationOptions = [
    `<option value="">None</option>`,
    ...((state.registry?.verificationPolicies) || []).map(
      (v) =>
        `<option value="${esc(v.id)}" ${v.id === editing?.verificationPolicyId ? "selected" : ""}>${esc(v.name)}</option>`,
    ),
  ].join("");
  const toolPermissionsText = Object.entries(editing?.toolPermissions || {})
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");

  const initialRole = editing?.role || AGENT_ROLES[0];

  viewRoot.innerHTML = `
    <div class="notice info section">
      <strong>Reusable agent profiles.</strong> Agents run via controlled task trees in Projects — choose what an agent helps with and which model it uses, then assign it to a task. File edits and shell commands still require approval.
    </div>

    <div class="card section">
      <h3 class="card-title">${editing ? "Edit agent profile" : "New agent profile"}</h3>
      <form id="agentForm">
        <div class="form-grid">
          <div class="field">
            <label for="agentName">Name</label>
            <input id="agentName" type="text" required maxlength="80" value="${esc(editing?.name || "")}" placeholder="e.g. Research Assistant" />
          </div>
          <div class="field">
            <label for="agentRole">Role</label>
            <select id="agentRole">${roleOptions}</select>
            <span class="hint" id="agentRoleHint">${esc(AGENT_ROLE_HINTS[initialRole] || "")}</span>
          </div>
          <div class="field">
            <label for="agentPurpose">What should this agent help with?</label>
            <input id="agentPurpose" type="text" maxlength="2000" value="${esc(editing?.purpose || "")}" placeholder="e.g. Break down specs and review changes" />
          </div>
          <div class="field">
            <label for="agentRegistryModel">Registered model (optional)</label>
            <select id="agentRegistryModel">${registryModelOptions}</select>
            <span class="hint">Pins a saved model and sets its provider. Fails clearly if unavailable — never substitutes another model.</span>
          </div>
          <div class="field">
            <label for="agentProvider">Model provider</label>
            <select id="agentProvider">${providerOptions}</select>
          </div>
        </div>
        <div class="field" style="margin-top: 0.65rem">
          <label for="agentInstructions">Standing instructions</label>
          <textarea id="agentInstructions" rows="2" maxlength="10000" placeholder="Guidance, tone, or constraints for this agent">${esc(editing?.instructions || "")}</textarea>
        </div>

        <details class="advanced" id="agentAdvanced" style="margin-top: 0.85rem" ${state.agentsAdvancedOpen ? "open" : ""}>
          <summary>Specialist, access &amp; runtime settings</summary>
          <div class="form-grid" style="margin-top: 0.65rem">
            <div class="field">
              <label for="agentMemoryAccess">Memory access</label>
              <select id="agentMemoryAccess">
                <option value="none" ${editing?.memoryAccess === "none" ? "selected" : ""}>None</option>
                <option value="project" ${(!editing || editing.memoryAccess === "project") ? "selected" : ""}>Project-scoped (global + project only)</option>
                <option value="all" ${editing?.memoryAccess === "all" ? "selected" : ""}>All allowed local memory (includes private)</option>
              </select>
            </div>
            <div class="field">
              <label for="agentContextBudget">Context budget (tokens, optional)</label>
              <input id="agentContextBudget" type="number" min="100" step="1" value="${editing?.contextBudget === null || editing?.contextBudget === undefined ? "" : esc(editing.contextBudget)}" placeholder="default 4000" />
            </div>
            <div class="field">
              <label for="agentSpendingLimit">Spending limit USD (optional)</label>
              <input id="agentSpendingLimit" type="number" min="0" step="0.0001" value="${editing?.spendingLimitUsd === null || editing?.spendingLimitUsd === undefined ? "" : esc(editing.spendingLimitUsd)}" placeholder="inherits global / task limit" />
            </div>
            <div class="field">
              <label for="agentMaxConcurrency">Max concurrency</label>
              <input id="agentMaxConcurrency" type="number" min="1" max="8" step="1" value="${esc(editing?.maxConcurrency ?? 1)}" />
            </div>
            <div class="field">
              <label for="agentVerificationPolicy">Verification policy</label>
              <select id="agentVerificationPolicy">${verificationOptions}</select>
              <span class="hint">Optional reviewer gate used during explicit task review when the policy is enabled.</span>
            </div>
            <div class="field">
              <label for="agentModel">Model ID override (optional)</label>
              <input id="agentModel" type="text" maxlength="120" value="${esc(editing?.model || "")}" placeholder="Leave empty to use registered or provider default" />
              <span class="hint">A non-empty override takes precedence over a saved registry model; typing an override clears the registry selection.</span>
            </div>
            <div class="field">
              <label for="agentRuntime">Execution runtime</label>
              <select id="agentRuntime">${runtimeOptions}</select>
              <span class="hint">Only the OpenCode runtime executes task trees today (OpenCode always runs its <code>build</code> agent; your profile shapes the prompt, permissions, model, memory scope and budgets around it). Other runtimes are stored configuration only.</span>
            </div>
          </div>
          <div class="field" style="margin-top: 0.65rem">
            <label for="agentDescription">Longer description (optional)</label>
            <textarea id="agentDescription" rows="2" maxlength="2000" placeholder="Optional notes about when to pick this profile">${esc(editing?.description || "")}</textarea>
          </div>
          <div class="field" style="margin-top: 0.65rem">
            <label for="agentToolPermissions">Tool permissions (comma separated name=allow|ask|deny; can only narrow global policy)</label>
            <input id="agentToolPermissions" type="text" maxlength="1000" value="${esc(toolPermissionsText)}" placeholder="e.g. edit=ask, shell=ask, edit=deny" />
          </div>
          <div class="field" style="margin-top: 0.65rem">
            <label for="agentProjectIds">Allowed project ids (comma separated; empty = any project)</label>
            <input id="agentProjectIds" type="text" maxlength="1000" value="${esc((editing?.projectIds || []).join(", "))}" placeholder="Optional project ids" />
          </div>
          <div class="field" style="margin-top: 0.65rem">
            <label for="agentPermissions">Permission labels (descriptive only — enforcement is via Tool permissions)</label>
            <input id="agentPermissions" type="text" maxlength="800" value="${esc((editing?.permissions || []).join(", "))}" placeholder="e.g. read, plan" />
          </div>
        </details>

        <div class="form-actions">
          <button type="submit" class="btn primary">${editing ? "Save agent" : "Create agent"}</button>
          ${editing ? `<button type="button" class="btn ghost" id="cancelAgentEdit">Cancel</button>` : ""}
        </div>
      </form>
    </div>

    <div class="grid two-col">
      ${
        state.agents.length === 0
          ? `<div class="card"><div class="empty-state"><strong>No agents defined</strong>Create an agent profile above.</div></div>`
          : state.agents
              .map((a) => {
                const isExecutable = !a.runtime || a.runtime.kind === "opencode";
                return `
          <div class="item-card">
            <div class="row spread">
              <span class="item-title">${esc(a.name)}</span>
              <div class="row">
                <span class="badge-role">${esc(a.role)}</span>
                <span class="chip ${isExecutable ? "COMPLETED" : "PENDING"}">${isExecutable ? "Executable in Projects" : "Profile only"}</span>
              </div>
            </div>
            <div class="item-body">${esc(a.purpose || a.description || "No purpose set")}</div>
            <dl class="kv">
              <dt>Model</dt><dd>${agentModelLine(a)}</dd>
              <dt>Provider</dt><dd>${esc(a.providerLabel || a.providerId)}</dd>
              <dt>Runtime</dt><dd>${a.runtime ? `${esc(a.runtime.name)} (${esc(a.runtime.kind)})` : "Default (OpenCode)"}</dd>
              <dt>Memory</dt><dd>${esc(a.memoryAccess || "project")}${(a.projectIds || []).length > 0 ? ` · projects: ${esc(a.projectIds.join(", "))}` : " · any project"}</dd>
              <dt>Budgets</dt><dd>context: ${a.contextBudget === null || a.contextBudget === undefined ? "default 4000" : esc(a.contextBudget)} · spend: ${a.spendingLimitUsd === null || a.spendingLimitUsd === undefined ? "inherit" : "$" + esc(a.spendingLimitUsd)} · concurrency: ${esc(a.maxConcurrency ?? 1)}</dd>
              <dt>Tool permissions</dt><dd>${
                Object.keys(a.toolPermissions || {}).length > 0
                  ? Object.entries(a.toolPermissions).map(([k, v]) => `<span class="tag">${esc(k)}=${esc(v)}</span>`).join(" ")
                  : `<span class="muted">inherit global</span>`
              }</dd>
              <dt>Verification</dt><dd>${a.verificationPolicyId ? `${esc(a.verificationPolicyId)} <span class="muted">(stored only — not wired to automatic verification or task review)</span>` : "none"}</dd>
              ${a.permissions && a.permissions.length > 0 ? `<dt>Permission labels</dt><dd>${a.permissions.map((p) => `<span class="tag">${esc(p)}</span>`).join(" ")} <span class="muted">(descriptive only — not enforced)</span></dd>` : ""}
              <dt>Execution</dt><dd class="muted">${!isExecutable
                ? "Profile only — this runtime does not execute task trees yet; switch runtime to Default (OpenCode) to run in Projects"
                : a.modelSource === "registry"
                  ? "Registry model pins execution when its provider is offered by OpenCode (fails clearly if disabled/unavailable, no substitute); otherwise it is chat/routing configuration and OpenCode execution falls back, recorded in task history"
                  : a.modelSource === "override"
                    ? "Model override applies at execution; it must be offered by OpenCode or the run fails (no substitute)"
                    : "No model pinned — execution picks a live free/default OpenCode model and records the choice in task history"}</dd>
            </dl>
            <div class="item-actions">
              <button type="button" class="btn sm" data-edit-agent="${esc(a.id)}">Edit</button>
              <button type="button" class="btn sm danger" data-delete-agent="${esc(a.id)}">Delete</button>
            </div>
          </div>`;
              })
              .join("")
      }
    </div>
  `;

  bindAgentsEvents();
}

function bindAgentsEvents() {
  const form = document.getElementById("agentForm");
  const roleSelect = document.getElementById("agentRole");
  const roleHint = document.getElementById("agentRoleHint");
  if (roleSelect && roleHint) {
    roleSelect.addEventListener("change", () => {
      roleHint.textContent = AGENT_ROLE_HINTS[roleSelect.value] || "";
    });
  }
  const agentAdvanced = document.getElementById("agentAdvanced");
  if (agentAdvanced) {
    agentAdvanced.addEventListener("toggle", () => {
      state.agentsAdvancedOpen = agentAdvanced.open;
    });
  }
  const registrySelect = document.getElementById("agentRegistryModel");
  const providerSelect = document.getElementById("agentProvider");
  const modelInput = document.getElementById("agentModel");
  if (registrySelect && providerSelect && modelInput) {
    registrySelect.addEventListener("change", () => {
      const model = (state.registryModels || []).find((m) => m.id === registrySelect.value);
      if (!model) return;
      if (![...providerSelect.options].some((o) => o.value === model.providerId)) {
        const opt = document.createElement("option");
        opt.value = model.providerId;
        opt.textContent = model.providerId;
        providerSelect.appendChild(opt);
      }
      providerSelect.value = model.providerId;
      modelInput.value = "";
    });
    modelInput.addEventListener("input", () => {
      if (modelInput.value.trim()) registrySelect.value = "";
    });
    providerSelect.addEventListener("change", () => {
      const model = (state.registryModels || []).find((m) => m.id === registrySelect.value);
      if (model && model.providerId !== providerSelect.value) registrySelect.value = "";
    });
  }
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const toolPermissions = {};
    for (const part of readTags(document.getElementById("agentToolPermissions").value)) {
      const [name, effect] = part.split("=").map((x) => x.trim());
      if (!name || !["allow", "ask", "deny"].includes(effect)) {
        toast(`Invalid tool permission "${part}" (use name=allow|ask|deny)`, "error");
        return;
      }
      toolPermissions[name] = effect;
    }
    const contextBudgetRaw = document.getElementById("agentContextBudget").value.trim();
    const spendingRaw = document.getElementById("agentSpendingLimit").value.trim();
    const payload = {
      name: document.getElementById("agentName").value.trim(),
      role: document.getElementById("agentRole").value,
      purpose: document.getElementById("agentPurpose").value.trim(),
      runtimeId: document.getElementById("agentRuntime").value || null,
      providerId: document.getElementById("agentProvider").value,
      modelRegistryId: document.getElementById("agentRegistryModel").value || null,
      model: document.getElementById("agentModel").value.trim(),
      description: document.getElementById("agentDescription").value.trim(),
      instructions: document.getElementById("agentInstructions").value.trim(),
      toolPermissions,
      projectIds: readTags(document.getElementById("agentProjectIds").value),
      memoryAccess: document.getElementById("agentMemoryAccess").value,
      contextBudget: contextBudgetRaw === "" ? null : Number(contextBudgetRaw),
      spendingLimitUsd: spendingRaw === "" ? null : Number(spendingRaw),
      maxConcurrency: Number(document.getElementById("agentMaxConcurrency").value || 1),
      verificationPolicyId: document.getElementById("agentVerificationPolicy").value || null,
      permissions: readTags(document.getElementById("agentPermissions").value),
    };
    try {
      if (state.editing.agentId) {
        await api(`/api/agents/${encodeURIComponent(state.editing.agentId)}`, {
          method: "PATCH",
          body: payload,
        });
        state.editing.agentId = null;
        toast("Agent updated", "ok");
      } else {
        await api("/api/agents", { method: "POST", body: payload });
        toast("Agent created", "ok");
      }
      await reloadCurrentView();
    } catch (err) {
      toast(err.message, "error");
    }
  });
  const cancel = document.getElementById("cancelAgentEdit");
  if (cancel) {
    cancel.addEventListener("click", () => {
      state.editing.agentId = null;
      renderAgents();
    });
  }
  document.querySelectorAll("[data-edit-agent]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.editing.agentId = btn.getAttribute("data-edit-agent");
      renderAgents();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });
  document.querySelectorAll("[data-delete-agent]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-delete-agent");
      if (!window.confirm("Delete this agent definition?")) return;
      try {
        await api(`/api/agents/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (state.editing.agentId === id) state.editing.agentId = null;
        toast("Agent deleted", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

function renderMemory() {
  const editing = state.editing.memoryId
    ? state.memories.find((m) => m.id === state.editing.memoryId)
    : null;
  const projectOptions = projectOptionsHtml(editing?.projectId || null);
  viewRoot.innerHTML = `
    <div class="notice info section">
      <strong>Memory scopes and explicit use.</strong> Notes stay local unless included in a request.
      Chat includes only notes you explicitly check in its <em>Memory context</em> panel; project notes
      appear only under their own project, and private notes reach a remote provider only when you
      explicitly select them there. Coding tasks use the assigned agent's memory access + task project
      scope and record the selected note titles/visibility in task history.
    </div>
    <div class="card section">
      <h3 class="card-title">Search memory</h3>
      <form id="memorySearchForm" class="form-grid">
        <div class="field">
          <label for="memorySearch">Search text</label>
          <input id="memorySearch" type="search" placeholder="Title, content, tag, source…" value="${esc(state.memoryFilters.q)}" />
        </div>
        <div class="field">
          <label for="memoryTag">Tag filter</label>
          <input id="memoryTag" type="text" placeholder="e.g. architecture" value="${esc(state.memoryFilters.tag)}" />
        </div>
        <div class="field">
          <label for="memoryProjectFilter">Project filter</label>
          <select id="memoryProjectFilter">${projectOptionsHtml(state.memoryFilters.projectId || null)}</select>
        </div>
        <div class="form-actions" style="margin-top: 0">
          <button type="submit" class="btn primary">Search</button>
          <button type="button" class="btn ghost" id="clearMemorySearch">Clear</button>
        </div>
      </form>
    </div>

    <div class="card section">
      <h3 class="card-title">${editing ? "Edit memory note" : "New memory note"}</h3>
      <form id="memoryForm" class="stack">
        <div class="field">
          <label for="memoryTitle">Title</label>
          <input id="memoryTitle" type="text" required maxlength="160" value="${esc(editing?.title || "")}" placeholder="e.g. Local model endpoint" />
        </div>
        <div class="field">
          <label for="memoryContent">Content</label>
          <textarea id="memoryContent" rows="3" required maxlength="20000" placeholder="What should ZenAgentic remember?">${esc(editing?.content || "")}</textarea>
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="memoryTags">Tags (comma separated)</label>
            <input id="memoryTags" type="text" maxlength="800" value="${esc((editing?.tags || []).join(", "))}" placeholder="e.g. local, qwen" />
          </div>
          <div class="field">
            <label for="memorySource">Source</label>
            <input id="memorySource" type="text" maxlength="240" value="${esc(editing?.source || "")}" placeholder="e.g. README.md, conversation, manual" />
          </div>
          <div class="field">
            <label for="memoryProject">Project</label>
            <select id="memoryProject">${projectOptions}</select>
          </div>
          <div class="field">
            <label for="memoryVisibility">Sharing / visibility</label>
            <select id="memoryVisibility">
              <option value="private" ${(editing?.visibility || "private") === "private" ? "selected" : ""}>Private (local only)</option>
              <option value="project" ${editing?.visibility === "project" ? "selected" : ""}>Project (this project only)</option>
              <option value="global" ${editing?.visibility === "global" ? "selected" : ""}>Global (shared context)</option>
            </select>
          </div>
          <div class="field">
            <label for="memoryKind">Kind (what sort of claim this is)</label>
            <select id="memoryKind">
              <option value="" ${!editing?.kind ? "selected" : ""}>Unspecified</option>
              ${["user_statement", "external_fact", "agent_observation", "task_outcome", "summary", "hypothesis", "procedure"].map((k) => `<option value="${k}" ${editing?.kind === k ? "selected" : ""}>${k}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label for="memoryDerivedFrom">Derived from (optional, for summaries)</label>
            <input id="memoryDerivedFrom" type="text" maxlength="240" value="${esc(editing?.derivedFrom || "")}" placeholder="e.g. the source note this summarises" />
          </div>
        </div>
        <div class="form-actions">
          <button type="submit" class="btn primary">${editing ? "Save note" : "Save note"}</button>
          ${editing ? `<button type="button" class="btn ghost" id="cancelMemoryEdit">Cancel</button>` : ""}
        </div>
      </form>
    </div>

    ${state.memories.some((m) => m.status === "proposed") ? `
    <div class="card">
      <div class="card-head">
        <h3 class="card-title">Proposed notes (not active until you approve)</h3>
      </div>
      <div class="stack">
        ${state.memories
          .filter((m) => m.status === "proposed")
          .map(
            (m) => `
          <div class="item-card">
            <div class="row spread">
              <span class="item-title">${esc(m.title)}</span>
              <div class="row">${m.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join(" ")}</div>
            </div>
            <div class="item-body">${esc(m.content)}</div>
            <div class="item-meta small muted">
              <span class="chip">${esc(m.visibility || "private")}</span>${m.kind ? `<span class="chip" title="Epistemic kind">${esc(m.kind)}</span>` : ""}
              ${m.projectName ? `<span>Project: ${esc(m.projectName)}</span>` : `<span>No project</span>`}
              <span>Source: ${esc(m.source || "not specified")}</span>
              <span>Updated ${esc(formatDate(m.updatedAt))}</span>
            </div>
            <div class="item-actions">
              <button type="button" class="btn sm primary" data-approve-memory="${esc(m.id)}">Approve</button>
              <button type="button" class="btn sm" data-reject-memory="${esc(m.id)}">Reject</button>
              <button type="button" class="btn sm" data-edit-memory="${esc(m.id)}">Edit</button>
            </div>
          </div>`,
          )
          .join("")}
      </div>
    </div>` : ""}

    <div class="card">
      <div class="card-head">
        <h3 class="card-title">Saved notes (${state.memories.filter((m) => m.status !== "proposed").length})</h3>
        ${state.memoryFilters.q || state.memoryFilters.tag || state.memoryFilters.projectId ? `<span class="pill">Filtered</span>` : ""}
      </div>
      <div class="stack">
        ${
          state.memories.length === 0
            ? `<div class="empty-state"><strong>No memory notes found</strong>${state.memoryFilters.q || state.memoryFilters.tag ? "Try clearing the search filters." : "Save your first note above."}</div>`
            : state.memories.filter((m) => m.status !== "proposed")
                .map(
                  (m) => `
              <div class="item-card">
                <div class="row spread">
                  <span class="item-title">${esc(m.title)}</span>
                  <div class="row">${m.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join(" ")}</div>
                </div>
                <div class="item-body">${esc(m.content)}</div>
                <div class="item-meta small muted">
                  <span class="chip">${esc(m.visibility || "private")}</span>${m.kind ? `<span class="chip" title="Epistemic kind">${esc(m.kind)}</span>` : ""}
                  ${m.stale ? `<span class="chip REVIEW" title="Not updated in over 90 days">stale</span>` : ""}
                  ${(m.conflictingWith || []).length ? `<span class="chip FAILED" title="Similar title, different content">conflicting</span>` : ""}
                  ${m.projectName ? `<span>Project: ${esc(m.projectName)}</span>` : `<span>No project</span>`}
                  <span>Source: ${esc(m.source || "not specified")}</span>
                  <span>Created ${esc(formatDate(m.createdAt))}</span>
                  <span>Updated ${esc(formatDate(m.updatedAt))}</span>
                </div>
                <div class="item-actions">
                  <button type="button" class="btn sm" data-edit-memory="${esc(m.id)}">Edit</button>
                  <button type="button" class="btn sm danger" data-delete-memory="${esc(m.id)}">Delete</button>
                </div>
              </div>`,
                )
                .join("")
        }
      </div>
    </div>
  `;
  bindMemoryEvents();
}

function bindMemoryEvents() {
  document.getElementById("memorySearchForm").addEventListener("submit", (e) => {
    e.preventDefault();
    state.memoryFilters.q = document.getElementById("memorySearch").value.trim();
    state.memoryFilters.tag = document.getElementById("memoryTag").value.trim();
    state.memoryFilters.projectId = document.getElementById("memoryProjectFilter").value;
    void reloadCurrentView();
  });
  document.getElementById("clearMemorySearch").addEventListener("click", () => {
    state.memoryFilters.q = "";
    state.memoryFilters.tag = "";
    state.memoryFilters.projectId = "";
    void reloadCurrentView();
  });
  const form = document.getElementById("memoryForm");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      title: document.getElementById("memoryTitle").value.trim(),
      content: document.getElementById("memoryContent").value.trim(),
      tags: readTags(document.getElementById("memoryTags").value),
      source: document.getElementById("memorySource").value.trim(),
      projectId: document.getElementById("memoryProject").value || null,
      visibility: document.getElementById("memoryVisibility").value,
      kind: document.getElementById("memoryKind")?.value || null,
      derivedFrom: document.getElementById("memoryDerivedFrom")?.value.trim() || "",
    };
    try {
      if (state.editing.memoryId) {
        await api(`/api/memories/${encodeURIComponent(state.editing.memoryId)}`, {
          method: "PATCH",
          body: payload,
        });
        state.editing.memoryId = null;
        toast("Memory note updated", "ok");
      } else {
        await api("/api/memories", { method: "POST", body: payload });
        toast("Memory note saved", "ok");
      }
      await reloadCurrentView();
    } catch (err) {
      toast(err.message, "error");
    }
  });
  const cancel = document.getElementById("cancelMemoryEdit");
  if (cancel) {
    cancel.addEventListener("click", () => {
      state.editing.memoryId = null;
      renderMemory();
    });
  }
  document.querySelectorAll("[data-edit-memory]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.editing.memoryId = btn.getAttribute("data-edit-memory");
      renderMemory();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });
  document.querySelectorAll("[data-delete-memory]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-delete-memory");
      if (!window.confirm("Delete this memory note?")) return;
      try {
        await api(`/api/memories/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (state.editing.memoryId === id) state.editing.memoryId = null;
        toast("Memory note deleted", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  document.querySelectorAll("[data-approve-memory]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-approve-memory");
      try {
        await api(`/api/memories/${encodeURIComponent(id)}/approve`, { method: "POST" });
        toast("Memory approved and now active", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  document.querySelectorAll("[data-reject-memory]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-reject-memory");
      try {
        await api(`/api/memories/${encodeURIComponent(id)}/reject`, { method: "POST" });
        toast("Proposal rejected", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------

function renderInbox() {
  const notifications = state.inbox.notifications || [];
  const unread = state.inbox.unreadCount || 0;
  viewRoot.innerHTML = `
    <div class="card">
      <div class="card-head">
        <h3 class="card-title">Notifications (${notifications.length}) · ${unread} unread</h3>
        <button id="markAllRead" type="button" class="btn sm" ${unread === 0 ? "disabled" : ""}>Mark all read</button>
      </div>
      <div class="stack">
        ${
          notifications.length === 0
            ? `<div class="empty-state"><strong>Inbox is empty</strong>Task completions, errors, approvals and system notices will appear here.</div>`
            : notifications
                .map(
                  (n) => `
              <div class="inbox-item ${n.read ? "" : "unread"}">
                <span class="dot ${n.read ? "muted" : "checking"}"></span>
                <div class="inbox-main">
                  <div class="row spread">
                    <span class="inbox-title">${esc(n.title)}</span>
                    <span class="chip">${esc(INBOX_LABELS[n.type] || n.type)}</span>
                  </div>
                  ${n.message ? `<div class="inbox-msg">${esc(n.message)}</div>` : ""}
                  <div class="inbox-meta">
                    <span>${esc(formatDate(n.createdAt))}</span>
                    <span>${n.read ? "Read" : "Unread"}</span>
                  </div>
                </div>
                <div class="item-actions">
                  ${n.read ? "" : `<button type="button" class="btn sm primary" data-read-inbox="${esc(n.id)}">Mark read</button>`}
                  <button type="button" class="btn sm danger" data-delete-inbox="${esc(n.id)}">Delete</button>
                </div>
              </div>`,
                )
                .join("")
        }
      </div>
    </div>
  `;
  bindInboxEvents();
}

function bindInboxEvents() {
  const markAll = document.getElementById("markAllRead");
  if (markAll) {
    markAll.addEventListener("click", async () => {
      try {
        const res = await api("/api/inbox/read-all", { method: "POST" });
        toast(`Marked ${res.updated} notification(s) as read`, "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }
  document.querySelectorAll("[data-read-inbox]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api(`/api/inbox/${encodeURIComponent(btn.getAttribute("data-read-inbox"))}`, {
          method: "PATCH",
          body: { read: true },
        });
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  document.querySelectorAll("[data-delete-inbox]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api(`/api/inbox/${encodeURIComponent(btn.getAttribute("data-delete-inbox"))}`, {
          method: "DELETE",
        });
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

async function downloadFile(url) {
  const res = await authFetch(url);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  const blob = await res.blob();
  const disposition = res.headers.get("content-disposition") || "";
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match ? match[1] : "download";
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  return filename;
}

function remoteTaskStatusPill(status) {
  const cls =
    status === "completed" ? "ok" : status === "failed" || status === "timed_out" ? "bad" : status === "uncertain" ? "warn" : "";
  return `<span class="pill ${cls}">${esc(status)}</span>`;
}

function renderDevices() {
  const d = state.devices;
  const workers = d.workers || [];
  const tasks = d.remoteTasks || [];
  const counts = d.counts || {};
  const online = workers.filter((w) => w.online).length;
  const tokenNotice = d.newWorkerToken
    ? `<div class="section card">
        <div class="card-head">
          <h3 class="card-title">New worker registration token (one-time)</h3>
          <span class="pill warn">Shown once</span>
        </div>
        <p class="muted">Store it on the worker machine as <code>ZENAGENTIC_WORKER_TOKEN</code>. It stays hidden until you click Reveal and cannot be retrieved after dismissing.</p>
        ${d.tokenRevealed ? `<code class="mono" id="dwTokenValue">${esc(d.newWorkerToken)}</code>` : `<p class="hint" id="dwTokenHidden">Token is hidden for safety. Click “Reveal one-time token” when ready to copy.</p>`}
        <div class="row" style="margin-top: 0.5rem">
          <button type="button" class="btn sm primary" id="dwRevealToken">${d.tokenRevealed ? "Hide token" : "Reveal one-time token"}</button>
          <button type="button" class="btn sm" id="dwDismissToken">Dismiss</button>
        </div>
      </div>`
    : "";
  const workerRows = workers.length
    ? workers
        .map(
          (w) => `<tr>
            <td><strong>${esc(w.name)}</strong><br><span class="muted mono">${esc(w.id)}</span></td>
            <td><span class="pill ${w.status === "active" ? "ok" : w.status === "revoked" ? "bad" : "warn"}">${esc(w.status)}</span>
                <span class="pill ${w.online ? "ok" : ""}">${w.online ? "online" : "offline"}</span></td>
            <td>${(w.capabilities || []).map((c) => `<span class="pill">${esc(c)}</span>`).join(" ") || '<span class="muted">none</span>'}
                <br><span class="muted">data: ${esc((w.dataClasses || []).join(", ") || "public only")}</span></td>
            <td>${esc(w.networkType || "none")}${w.networkAddress ? `<br><span class="mono">${esc(w.networkAddress)}</span>` : ""}</td>
            <td>${w.lastSeenAt ? formatDate(w.lastSeenAt) : "never"}${w.lastLatencyMs !== null && w.lastLatencyMs !== undefined ? `<br><span class="muted">heartbeat ${esc(w.lastLatencyMs)} ms</span>` : ""}</td>
            <td>${esc(formatObjectSummary(w.resources, "Not reported"))}<br><span class="muted">active tasks ${esc(w.activeTaskCount || 0)} / max ${esc(w.maxConcurrency || 1)}</span></td>
            <td>
              ${w.status === "pending" ? `<button type="button" class="btn sm primary" data-worker-approve="${esc(w.id)}">Approve</button>` : ""}
              ${w.status !== "revoked" ? `<button type="button" class="btn sm danger" data-worker-revoke="${esc(w.id)}">Revoke</button>` : ""}
            </td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="7" class="muted">No workers registered yet. Register a device below to run remote tasks. Local execution is unaffected.</td></tr>`;
  const workerMobileCards = workers.length
    ? workers
        .map(
          (w) => `
          <div class="item-card">
            <div class="row spread">
              <span class="item-title">${esc(w.name)}</span>
              <div class="row">
                <span class="pill ${w.online ? "ok" : ""}">${w.online ? "online" : "offline"}</span>
                <span class="pill ${w.status === "active" ? "ok" : w.status === "revoked" ? "bad" : "warn"}">${esc(w.status)}</span>
              </div>
            </div>
            <div class="item-meta">
              <span class="mono">${esc(w.id)}</span>
              <span>Last seen: ${w.lastSeenAt ? esc(formatDate(w.lastSeenAt)) : "never"}</span>
            </div>
            <div class="row" style="flex-wrap: wrap">
              ${(w.capabilities || []).map((c) => `<span class="pill">${esc(c)}</span>`).join("") || '<span class="muted small">no capabilities</span>'}
            </div>
            <div class="item-meta">
              <span>Network: ${esc(w.networkType || "none")}${w.networkAddress ? ` · ${esc(w.networkAddress)}` : ""}</span>
              <span>Data: ${esc((w.dataClasses || []).join(", ") || "public only")}</span>
              <span>Active tasks: ${esc(w.activeTaskCount || 0)} / ${esc(w.maxConcurrency || 1)}</span>
            </div>
            <div class="item-actions">
              ${w.status === "pending" ? `<button type="button" class="btn sm primary" data-worker-approve="${esc(w.id)}">Approve</button>` : ""}
              ${w.status !== "revoked" ? `<button type="button" class="btn sm danger" data-worker-revoke="${esc(w.id)}">Revoke</button>` : ""}
            </div>
          </div>`,
        )
        .join("")
    : `<div class="empty-state"><strong>No workers registered</strong>Register a device below to run remote tasks. Local execution is unaffected.</div>`;
  const taskRows = tasks.length
    ? tasks
        .map((t) => {
          const worker = workers.find((w) => w.id === (t.workerId || t.leaseWorkerId));
          const uncertain = t.status === "uncertain";
          return `<tr>
            <td><strong>${esc(t.kind)}</strong><br><span class="mono muted">${esc(t.id)}</span>
                ${t.idempotencyKey ? `<br><span class="muted">key: ${esc(t.idempotencyKey)}</span>` : ""}</td>
            <td>${remoteTaskStatusPill(t.status)}${t.cancelRequested ? '<br><span class="muted">cancel requested</span>' : ""}</td>
            <td>${worker ? esc(worker.name) : t.workerId || t.leaseWorkerId ? esc(t.workerId || t.leaseWorkerId) : '<span class="muted">any authorised worker</span>'}
                <br><span class="muted">attempts ${esc(t.attempts)} / ${esc(t.maxAttempts)}</span></td>
            <td>${t.projectTaskId ? esc(t.projectTaskId) : "—"}<br><span class="muted">${formatDate(t.createdAt)}</span></td>
            <td>${t.error ? `<span class="muted">${esc(t.error)}</span>` : t.result ? `<span class="muted">${esc(JSON.stringify(t.result).slice(0, 220))}</span>` : "—"}</td>
            <td>
              <button type="button" class="btn sm" data-rt-details="${esc(t.id)}">Events</button>
              ${["queued", "leased", "running", "uncertain"].includes(t.status) ? `<button type="button" class="btn sm danger" data-rt-cancel="${esc(t.id)}">Cancel</button>` : ""}
              ${uncertain ? `<button type="button" class="btn sm primary" data-rt-requeue="${esc(t.id)}">Requeue (explicit)</button><button type="button" class="btn sm danger" data-rt-fail="${esc(t.id)}">Mark failed</button>` : ""}
            </td>
          </tr>
          <tr class="rt-detail-row" id="rtd-${esc(t.id)}" hidden><td colspan="6"><span class="muted">Loading events…</span></td></tr>`;
        })
        .join("")
    : `<tr><td colspan="6" class="muted">No remote tasks yet. Queued tasks whose workers disconnect become <strong>uncertain</strong> and are never silently rerun.</td></tr>`;
  const privateProviders = (d.providers || []).filter((p) => p.locationClass === "private-remote");
  viewRoot.innerHTML = `
    ${tokenNotice}
    <div class="section grid stats-grid">
      <div class="stat"><div class="stat-label">Workers online</div><div class="stat-value">${formatTokens(online)} / ${formatTokens(workers.length)}</div><div class="stat-hint">Heartbeat within 90s · per-worker tokens required</div></div>
      <div class="stat"><div class="stat-label">Queued &amp; remote tasks</div><div class="stat-value">${formatTokens(counts.queued || 0)} queued</div><div class="stat-hint">total ${formatTokens(tasks.length)} · running ${esc((counts.running || 0) + (counts.leased || 0))} · uncertain ${esc(counts.uncertain || 0)} · completed ${esc(counts.completed || 0)}</div></div>
      <div class="stat"><div class="stat-label">Local execution</div><div class="stat-value" style="color: var(--ok)">Unaffected</div><div class="stat-hint">${privateProviders.length ? `Private-remote providers: ${esc(privateProviders.map((p) => p.label).join(", "))}` : "Tasks on this device always work regardless of remote worker status"}</div></div>
    </div>

    <div class="section card">
      <div class="card-head">
        <h3 class="card-title">Remote workers</h3>
        <span class="pill">${workers.length} registered</span>
      </div>
      <div class="devices-desktop-only">
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Worker</th><th>Status</th><th>Capabilities</th><th>Network</th><th>Last seen</th><th>Resources</th><th></th></tr></thead>
          <tbody>${workerRows}</tbody>
        </table></div>
      </div>
      <div class="devices-mobile-only">${workerMobileCards}</div>

      <details class="collapsible-card">
        <summary>+ Register a worker (admin)</summary>
        <form id="dwCreateForm" class="form-grid" style="margin-top: 0.7rem">
          <div class="field"><label for="dwName">Name</label><input id="dwName" type="text" required maxlength="120" placeholder="e.g. desktop-gpu or vps-orchestrator"></div>
          <div class="field"><label for="dwNetworkType">Network type</label><select id="dwNetworkType"><option value="none">none / loopback</option><option value="tailscale">tailscale</option><option value="lan">lan</option><option value="other-private">other private</option></select></div>
          <div class="field"><label for="dwNetworkAddress">Network address (MagicDNS/IP, informational)</label><input id="dwNetworkAddress" type="text" maxlength="500" placeholder="desktop.tailnet.ts.net"></div>
          <div class="field"><label for="dwMaxConcurrency">Max concurrency</label><input id="dwMaxConcurrency" type="number" min="1" max="32" value="1"></div>
          <fieldset><legend>Capabilities</legend>
            ${["echo", "workspace-list", "workspace-read", "inference"].map((c) => `<label class="check"><input type="checkbox" class="dw-cap" value="${c}" ${c === "echo" ? "checked" : ""}> ${c}</label>`).join(" ")}
          </fieldset>
          <label class="check"><input type="checkbox" id="dwPrivateData"> Authorised for private-project data</label>
          <button type="submit" class="btn primary">Create worker (generates one-time token)</button>
        </form>
        <p class="hint" style="margin-top: 0.5rem">On the worker device: <code>ZENAGENTIC_WORKER_ID=… ZENAGENTIC_WORKER_TOKEN=… npm run worker</code> (see <code>docs/DISTRIBUTED.md</code>).</p>
      </details>
    </div>

    <div class="grid two-col section">
      <div class="card">
        <div class="card-head">
          <h3 class="card-title">Remote task queue</h3>
          <span class="pill">${tasks.length} task(s)</span>
        </div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Task</th><th>Status</th><th>Worker / attempts</th><th>Linked task</th><th>Result / error</th><th></th></tr></thead>
          <tbody>${taskRows}</tbody>
        </table></div>
        <details class="collapsible-card">
          <summary>+ Assign a remote task</summary>
          <form id="rtCreateForm" class="form-grid" style="margin-top: 0.7rem">
            <div class="field"><label for="rtKind">Kind</label><select id="rtKind"><option value="echo">echo</option><option value="workspace-list">workspace-list</option><option value="workspace-read">workspace-read</option><option value="inference">inference</option></select></div>
            <div class="field"><label for="rtWorker">Worker</label><select id="rtWorker"><option value="">any authorised worker</option>${workers.filter((w) => w.status === "active").map((w) => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join("")}</select></div>
            <div class="field"><label for="rtPayload">Payload (JSON)</label><textarea id="rtPayload" rows="3">{"text": "hello from mission control"}</textarea></div>
            <div class="field"><label for="rtIdem">Idempotency key</label><input id="rtIdem" type="text" maxlength="200" placeholder="optional — resubmission returns the same task"></div>
            <div class="field"><label for="rtTimeout">Timeout (ms)</label><input id="rtTimeout" type="number" min="1000" max="600000" placeholder="default"></div>
            <div class="field"><label for="rtCost">Estimated cost USD</label><input id="rtCost" type="number" min="0" step="any" placeholder="unknown if empty"></div>
            <label class="check"><input type="checkbox" id="rtPrivate"> Payload contains private/project data</label>
            <label class="check"><input type="checkbox" id="rtAllowRemote"> I authorise sending this data remotely</label>
            <button type="submit" class="btn primary">Queue remote task</button>
          </form>
        </details>
      </div>

      <div class="card">
        <h3 class="card-title">Remote execution: privacy &amp; authorization</h3>
        <div class="callout-info" style="margin-top: 0.5rem">
          <strong>Network presence does not grant permission.</strong> Being online on a LAN or Tailscale network only means a device is reachable. A worker can run tasks only with its per-worker token and your explicit authorization.
        </div>
        <ul class="devices-policy-list">
          <li><span>✓</span><span><strong>Least-privilege workers:</strong> each device holds only its own token and cannot expand its declared capabilities.</span></li>
          <li><span>✓</span><span><strong>Explicit authorization:</strong> local-only or privacy-restricted tasks are never sent remotely without consent.</span></li>
          <li><span>✓</span><span><strong>Uncertain tasks never silently rerun:</strong> if a worker disconnects mid-task, it parks as <em>uncertain</em> until you explicitly requeue or mark failed.</span></li>
          <li><span>✓</span><span><strong>Local execution is unaffected:</strong> you can always run tasks locally on this device regardless of remote workers.</span></li>
        </ul>
      </div>
    </div>`;
  const revealBtn = document.getElementById("dwRevealToken");
  if (revealBtn) revealBtn.addEventListener("click", () => { d.tokenRevealed = !d.tokenRevealed; renderDevices(); });
  const dismiss = document.getElementById("dwDismissToken");
  if (dismiss) dismiss.addEventListener("click", () => { d.newWorkerToken = null; d.tokenRevealed = false; renderDevices(); });
  document.querySelectorAll("[data-worker-approve]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api(`/api/workers/${encodeURIComponent(btn.getAttribute("data-worker-approve"))}`, { method: "PATCH", body: { status: "active" } });
        toast("Worker approved");
        await reloadCurrentView();
      } catch (err) { toast(err.message, "error"); }
    });
  });
  document.querySelectorAll("[data-worker-revoke]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!window.confirm("Revoke this worker? It will immediately fail authentication.")) return;
      try {
        await api(`/api/workers/${encodeURIComponent(btn.getAttribute("data-worker-revoke"))}/revoke`, { method: "POST", body: {} });
        toast("Worker revoked");
        await reloadCurrentView();
      } catch (err) { toast(err.message, "error"); }
    });
  });
  const rtAction = async (path, body = {}) => {
    try {
      await api(path, { method: "POST", body });
      await reloadCurrentView();
    } catch (err) { toast(err.message, "error"); }
  };
  document.querySelectorAll("[data-rt-cancel]").forEach((btn) => btn.addEventListener("click", () => rtAction(`/api/remote-tasks/${encodeURIComponent(btn.getAttribute("data-rt-cancel"))}/cancel`)));
  document.querySelectorAll("[data-rt-requeue]").forEach((btn) => btn.addEventListener("click", () => {
    if (window.confirm("Requeue this uncertain task? The previous attempt may have partially executed; this is an explicit operator decision and is recorded.")) {
      rtAction(`/api/remote-tasks/${encodeURIComponent(btn.getAttribute("data-rt-requeue"))}/reconcile`, { action: "requeue" });
    }
  }));
  document.querySelectorAll("[data-rt-fail]").forEach((btn) => btn.addEventListener("click", () => rtAction(`/api/remote-tasks/${encodeURIComponent(btn.getAttribute("data-rt-fail"))}/reconcile`, { action: "fail", reason: "Marked failed by operator from Devices view" })));
  document.querySelectorAll("[data-rt-details]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-rt-details");
      const row = document.getElementById(`rtd-${CSS.escape(id)}`);
      if (!row) return;
      if (!row.hidden) { row.hidden = true; return; }
      row.hidden = false;
      try {
        const data = await api(`/api/remote-tasks/${encodeURIComponent(id)}`);
        const t = data.task;
        const events = (t.events || []).map((e) => `<div><span class="mono">${esc(e.createdAt)}</span> <strong>${esc(e.type)}</strong> ${esc(e.message)}${e.progress !== null && e.progress !== undefined ? ` (${esc(e.progress)}%)` : ""}</div>`).join("");
        row.innerHTML = `<td colspan="6"><div class="muted">Lease worker: ${esc(t.leaseWorkerId || "—")} · started ${esc(t.startedAt || "—")} · lease expires ${esc(t.leaseExpiresAt || "—")}</div>
          <div>${events || '<span class="muted">no events</span>'}</div>
          ${t.evidence ? `<div class="muted">evidence (untrusted): ${esc(formatObjectSummary(t.evidence))}</div>` : ""}
          ${t.usage && Object.keys(t.usage).length ? `<div class="muted">usage (worker-reported): ${esc(formatObjectSummary(t.usage))}</div>` : ""}</td>`;
      } catch (err) {
        row.innerHTML = `<td colspan="6" class="notice">${esc(err.message)}</td>`;
      }
    });
  });
  const createForm = document.getElementById("dwCreateForm");
  if (createForm) createForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const capabilities = [...document.querySelectorAll(".dw-cap:checked")].map((el) => el.value);
    try {
      const data = await api("/api/workers", {
        method: "POST",
        body: {
          name: document.getElementById("dwName").value.trim(),
          capabilities,
          networkType: document.getElementById("dwNetworkType").value,
          networkAddress: document.getElementById("dwNetworkAddress").value.trim(),
          maxConcurrency: Number(document.getElementById("dwMaxConcurrency").value || 1),
          dataClasses: document.getElementById("dwPrivateData").checked ? ["private-project"] : [],
        },
      });
      d.newWorkerToken = data.token;
      toast("Worker created — copy the token now");
      await reloadCurrentView();
    } catch (err) { toast(err.message, "error"); }
  });
  const rtForm = document.getElementById("rtCreateForm");
  if (rtForm) rtForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    let payload;
    try {
      payload = JSON.parse(document.getElementById("rtPayload").value || "{}");
    } catch {
      toast("Payload must be valid JSON", "error");
      return;
    }
    const body = {
      kind: document.getElementById("rtKind").value,
      workerId: document.getElementById("rtWorker").value || null,
      payload,
      idempotencyKey: document.getElementById("rtIdem").value.trim() || null,
      containsPrivateData: document.getElementById("rtPrivate").checked,
      allowRemoteData: document.getElementById("rtAllowRemote").checked,
    };
    const timeout = document.getElementById("rtTimeout").value;
    if (timeout) body.timeoutMs = Number(timeout);
    const cost = document.getElementById("rtCost").value;
    if (cost) body.estimatedCostUsd = Number(cost);
    try {
      const data = await api("/api/remote-tasks", { method: "POST", body });
      toast(data.deduplicated ? "Duplicate submission returned existing task" : "Remote task queued");
      await reloadCurrentView();
    } catch (err) { toast(err.message, "error"); }
  });
}

function renderSettings() {
  const usage = state.usage || {
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: null,
    pricingModels: [],
    byModel: [],
  };
  const errors = state.errors?.errors || [];
  const orch = state.registry?.orchestration || {
    maxParallelSessions: 1,
    defaultTimeoutMs: 120000,
    spendingLimitUsd: null,
    perTaskSpendingLimitUsd: null,
    maxDelegationDepth: 2,
  };
  viewRoot.innerHTML = `
    <div class="grid two-col">
      <div class="card">
        <h3 class="card-title">Execution &amp; budget limits</h3>
        <p class="hint">Enforced at task execution and model-request boundaries. Leave spending limits blank for no cap.</p>
        <form id="orchForm" class="stack">
          <div class="form-grid">
            <div class="field">
              <label for="orchMaxParallel">Max parallel coding sessions</label>
              <input id="orchMaxParallel" type="number" min="1" max="32" step="1" value="${esc(orch.maxParallelSessions)}" />
            </div>
            <div class="field">
              <label for="orchTimeoutMs">Default timeout (ms)</label>
              <input id="orchTimeoutMs" type="number" min="100" max="86400000" step="1" value="${esc(orch.defaultTimeoutMs)}" />
            </div>
            <div class="field">
              <label for="orchSpendingLimit">Aggregate spending limit USD (blank = none)</label>
              <input id="orchSpendingLimit" type="number" min="0" step="0.0001" value="${orch.spendingLimitUsd === null || orch.spendingLimitUsd === undefined ? "" : esc(orch.spendingLimitUsd)}" />
            </div>
            <div class="field">
              <label for="orchPerTaskLimit">Per-task spending limit USD (blank = none)</label>
              <input id="orchPerTaskLimit" type="number" min="0" step="0.0001" value="${orch.perTaskSpendingLimitUsd === null || orch.perTaskSpendingLimitUsd === undefined ? "" : esc(orch.perTaskSpendingLimitUsd)}" />
            </div>
            <div class="field">
              <label for="orchMaxDelegationDepth">Max delegation depth (0–10)</label>
              <input id="orchMaxDelegationDepth" type="number" min="0" max="10" step="1" value="${esc(orch.maxDelegationDepth ?? 2)}" />
            </div>
          </div>
          <div class="form-actions">
            <button type="submit" class="btn sm primary">Save limits</button>
          </div>
        </form>
        <div style="margin-top: 1rem; padding-top: 0.75rem; border-top: 1px solid var(--border)">
          <strong class="small">Where other configuration lives</strong>
          <p class="hint" style="margin: 0.25rem 0 0.5rem">Providers, API-key setup, models, and runtimes live in <strong>Models</strong>; OpenCode, MCP servers, and plugins live in <strong>Integrations</strong>.</p>
          <div class="row">
            <button type="button" class="btn sm" data-goto="models">Open Models</button>
            <button type="button" class="btn sm" data-goto="integrations">Open Integrations</button>
          </div>
        </div>
      </div>

      <div class="card">
        <h3 class="card-title">Storage, export &amp; backup</h3>
        <p class="muted small">Local SQLite database: <code>data/zenagentic.db</code> (<code>DATA_DIR</code> to move it).</p>
        <dl class="kv">
          <dt>Conversations &amp; messages</dt><dd>Saved</dd>
          <dt>Projects &amp; tasks</dt><dd>Saved, with task history</dd>
          <dt>Agents</dt><dd>Role definitions and permissions</dd>
          <dt>Memory notes</dt><dd>Saved, with tags, source and project</dd>
          <dt>Inbox</dt><dd>Real task, approval, error and system events</dd>
          <dt>Usage &amp; errors</dt><dd>Model, tokens, optional cost estimate</dd>
          <dt>Provider configs</dt><dd>Non-secret settings only (never API keys)</dd>
        </dl>
        <div class="form-actions">
          <button id="exportBtn" type="button" class="btn">Export JSON</button>
          <button id="backupBtn" type="button" class="btn primary">Download SQLite backup</button>
        </div>
        <p class="hint">Export JSON is human-readable. The SQLite backup is a complete copy of the database file.</p>
        <div class="form-actions" style="margin-top: 0.6rem">
          <input id="restoreFile" type="file" accept=".json,application/json" aria-label="JSON export to restore" />
          <button id="restoreBtn" type="button" class="btn">Restore JSON (merge)</button>
        </div>
        <p class="hint">Restore imports conversations, projects, tasks, agents, memory and non-secret configuration from an exported JSON file. Existing records are kept (merge); the active database file is never overwritten.</p>
      </div>
    </div>

    <div class="grid two-col section" style="margin-top: 1rem">
      <div class="card">
        <h3 class="card-title">Usage &amp; estimated cost</h3>
        <dl class="kv">
          <dt>Model requests recorded</dt><dd>${formatTokens(usage.requests)}</dd>
          <dt>Prompt tokens</dt><dd>${formatTokens(usage.promptTokens)}</dd>
          <dt>Completion tokens</dt><dd>${formatTokens(usage.completionTokens)}</dd>
          <dt>Total tokens</dt><dd>${formatTokens(usage.totalTokens)}</dd>
          <dt>Estimated API spend</dt><dd>${usage.estimatedCostUsd === null || usage.estimatedCostUsd === undefined ? "unavailable" : `$${Number(usage.estimatedCostUsd).toFixed(4)}`}</dd>
          <dt>Reported API spend</dt><dd>${usage.reportedCostUsd === null || usage.reportedCostUsd === undefined ? "unavailable" : `$${Number(usage.reportedCostUsd).toFixed(4)}`}</dd>
          <dt>Total spend (reported else estimated)</dt><dd>${esc(formatCost(usage))}</dd>
          <dt>Unknown-cost requests</dt><dd>${formatTokens(usage.unknownCostRequests || 0)}</dd>
          <dt>Pricing configured for</dt><dd>${usage.pricingModels && usage.pricingModels.length > 0 ? esc(usage.pricingModels.join(", ")) : "No model pricing configured"}</dd>
        </dl>
        ${
          usage.byModel && usage.byModel.length > 0
            ? `<div class="stack" style="margin-top: 0.75rem">${usage.byModel
                .map(
                  (m) => `
                <div class="list-item">
                  <span class="item-title">${esc(m.provider)} · ${esc(m.model)}</span>
                  <span class="item-meta"><span>${formatTokens(m.requests)} request(s)</span><span>${formatTokens(m.totalTokens)} tokens</span><span>${m.totalCostUsd === null || m.totalCostUsd === undefined ? "Cost unknown" : `$${Number(m.totalCostUsd).toFixed(4)}`}</span><span>latency: ${m.avgLatencyMs === null || m.avgLatencyMs === undefined ? "unknown" : Math.round(m.avgLatencyMs) + " ms"}</span><span>throughput: ${m.avgThroughputTps === null || m.avgThroughputTps === undefined ? "unknown" : m.avgThroughputTps.toFixed(1) + " tok/s"}</span></span>
                </div>`,
                )
                .join("")}</div>`
            : `<div class="empty-state" style="margin-top: 0.75rem"><strong>No usage yet</strong>Usage is recorded only when a model actually responds.</div>`
        }
        <p class="hint">To enable cost estimates, add a <code>MODEL_PRICING</code> JSON value to <code>.env</code>, e.g. <code>{"deepseek-chat":{"inputPer1M":0.27,"outputPer1M":1.10}}</code> (example only — check current prices with your provider).</p>
      </div>

      <div class="card">
        <h3 class="card-title">Recent errors</h3>
        ${
          errors.length === 0
            ? `<div class="empty-state"><strong>No errors recorded</strong>Failed model requests will be logged here.</div>`
            : `<div class="stack">${errors
                .map(
                  (err) => `
              <div class="item-card">
                <div class="row spread">
                  <span class="item-title">${esc(err.provider || "unknown provider")}${err.status ? ` · HTTP ${err.status}` : ""}</span>
                  <span class="item-meta small muted">${esc(formatDate(err.createdAt))}</span>
                </div>
                <div class="item-body">${esc(err.message)}</div>
              </div>`,
                )
                .join("")}</div>`
        }
      </div>
    </div>

    <details class="advanced" ${state.settingsAdvancedOpen ? "open" : ""}>
      <summary>Advanced registries &amp; routing</summary>
      ${registrySectionHtml(state.registry)}
    </details>

    <div class="card">
      <h3 class="card-title">About ZenAgentic</h3>
      <dl class="kv">
        <dt>Version</dt><dd>${esc(state.health?.version || "0.1.0")}</dd>
        <dt>Server</dt><dd>Local Node.js server on this device</dd>
        <dt>AI execution</dt><dd>Chat, provider tests, Coding Agent (OpenCode), controlled task-tree execution via OpenCode, manual task review (deterministic checks + optional explicit model review) and remote workers are implemented; automatic verification execution is not yet implemented.</dd>
      </dl>
    </div>
  `;

  document.getElementById("exportBtn").addEventListener("click", async () => {
    try {
      const filename = await downloadFile("/api/export");
      toast(`Exported ${filename}`, "ok");
    } catch (err) {
      toast(`Export failed: ${err.message}`, "error");
    }
  });
  document.getElementById("backupBtn").addEventListener("click", async () => {
    try {
      const filename = await downloadFile("/api/backup");
      toast(`Downloaded ${filename}`, "ok");
      await refreshInboxBadge();
    } catch (err) {
      toast(`Backup failed: ${err.message}`, "error");
    }
  });
  document.getElementById("restoreBtn").addEventListener("click", async () => {
    const fileInput = document.getElementById("restoreFile");
    const file = fileInput.files && fileInput.files[0];
    if (!file) {
      toast("Choose an exported JSON file first", "error");
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      if (
        !window.confirm(
          "Restore this JSON export into the current workspace? Existing records are kept (merge).",
        )
      ) {
        return;
      }
      const result = await api("/api/restore", {
        method: "POST",
        body: { export: parsed, mode: "merge" },
      });
      const c = result.counts;
      toast(
        `Restored: ${c.conversations} chat(s), ${c.projects} project(s), ${c.tasks} task(s), ${c.agents} agent(s), ${c.memories} note(s)`,
        "ok",
      );
      await refreshInboxBadge();
      await reloadCurrentView();
    } catch (err) {
      toast(`Restore failed: ${err.message}`, "error");
    }
  });
  viewRoot.querySelectorAll("[data-goto]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-goto");
      if (target) navigate(target);
    });
  });
  bindRegistryEvents();
  const advancedDetails = viewRoot.querySelector("details.advanced");
  if (advancedDetails) {
    advancedDetails.addEventListener("toggle", () => {
      state.settingsAdvancedOpen = advancedDetails.open;
    });
  }
}

function registrySectionHtml(registry) {
  if (!registry) {
    return `<div class="card section"><h3 class="card-title">Universal orchestration foundation</h3><p class="muted">Registry data unavailable.</p></div>`;
  }
  const providers = registry.providers || [];
  const models = registry.models || [];
  const runtimes = registry.runtimes || [];
  const tools = registry.tools || [];
  const policies = registry.verificationPolicies || [];
  const routes = registry.routingRules || [];
  const agents = state.agents || [];
  const enabledModels = models.filter((m) => m.enabled);
  const modelOptions =
    enabledModels.length === 0
      ? `<option value="">No enabled registry models</option>`
      : enabledModels
          .map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`)
          .join("");
  const agentOptions =
    agents.length === 0
      ? `<option value="">No agents</option>`
      : agents
          .map((a) => `<option value="${esc(a.id)}">${esc(a.name)} (${esc(a.role)})</option>`)
          .join("");

  return `
    <div class="card section">
      <h3 class="card-title">Advanced policies, routing &amp; registry summary</h3>
      <p class="hint">
        Providers, models, and runtimes are managed in <strong>Models</strong>; OpenCode, MCP servers, and plugins are managed in <strong>Integrations</strong>.
        Use this section for tool permissions, verification policies, deterministic task routing rules, and the relationship view.
      </p>

      <div class="grid two-col" style="margin-top: 0.75rem">
        <div class="item-card">
          <strong class="item-title">Registry summary</strong>
          <dl class="kv">
            <dt>Providers</dt><dd>${providers.length} total · ${providers.filter((p) => p.enabled).length} enabled</dd>
            <dt>Models</dt><dd>${models.length} total · ${models.filter((m) => m.enabled).length} enabled</dd>
            <dt>Runtimes</dt><dd>${runtimes.length} total · ${runtimes.filter((r) => r.enabled).length} enabled</dd>
            <dt>Tools / plugins / MCP</dt><dd>${tools.length} total · ${tools.filter((t) => t.enabled).length} enabled</dd>
            <dt>Verification policies</dt><dd>${policies.length} total · ${policies.filter((p) => p.enabled).length} enabled</dd>
            <dt>Routing rules</dt><dd>${routes.length} total · ${routes.filter((r) => r.enabled).length} enabled</dd>
            <dt>Integrations</dt><dd>${(registry.integrations || []).length} total · ${(registry.integrations || []).filter((i) => i.enabled).length} enabled</dd>
            <dt>Agents</dt><dd>${agents.length}</dd>
          </dl>
        </div>

        <div class="item-card">
          <strong class="item-title">Tools, plugins &amp; MCP permissions</strong>
          <p class="hint">Each entry has its own enabled state, permissions and JSON configuration. Built-in toggles affect new coding sessions; MCP execution is configured in Integrations.</p>
          <div class="stack">
            ${tools
              .map(
                (t) => `
              <div class="list-item">
                <div class="row spread">
                  <span class="item-title">${esc(t.name)} <span class="pill">${esc(t.kind)}</span></span>
                  <button type="button" class="btn sm ${t.enabled ? "" : "ghost"}" data-toggle-tool="${esc(t.id)}" data-enabled="${t.enabled ? "1" : "0"}">${t.enabled ? "Disable" : "Enable"}</button>
                </div>
                <span class="item-meta">
                  <span class="chip ${t.enabled ? "COMPLETED" : "FAILED"}">${t.enabled ? "enabled" : "disabled"}</span>
                  <span>effect: ${esc(t.permissions?.effect ?? "not set")}</span>
                  <span>config: ${esc(formatObjectSummary(t.config, "none"))}</span>
                </span>
                <span class="item-meta"><span>${esc(t.description || "No description")}</span></span>
              </div>`,
              )
              .join("")}
          </div>
          <form id="toolForm" class="stack" style="margin-top: 0.6rem">
            <div class="form-grid">
              <div class="field"><label for="toolName">Name</label><input id="toolName" type="text" placeholder="e.g. my_plugin" /></div>
              <div class="field"><label for="toolKind">Kind</label><select id="toolKind"><option value="plugin">plugin</option><option value="mcp">mcp</option><option value="builtin">builtin</option></select></div>
              <div class="field"><label for="toolEffect">Permission effect</label><select id="toolEffect"><option value="ask">ask</option><option value="allow">allow</option><option value="deny">deny</option></select></div>
              <div class="field"><label for="toolDescription">Description</label><input id="toolDescription" type="text" placeholder="Optional" /></div>
            </div>
            <div class="form-actions"><button type="submit" class="btn sm">Add tool / plugin</button></div>
          </form>
        </div>
      </div>

      <div class="grid two-col" style="margin-top: 0.75rem">
        <div class="item-card">
          <strong class="item-title">Verification policies</strong>
          <p class="hint">Manual Coding Agent review uses the first enabled policy with a reviewer model (you can also point a policy at a reviewer agent). Remote reviewer models require explicit consent. Paid/external review calls are never automatic; automatic verification execution is not implemented yet.</p>
          <div class="stack">
            ${
              policies.length === 0
                ? `<div class="empty-state">No verification policies.</div>`
                : policies
                    .map(
                      (p) => `
                <div class="list-item">
                  <div class="row spread">
                    <span class="item-title">${esc(p.name)}</span>
                    <button type="button" class="btn sm ${p.enabled ? "" : "ghost"}" data-toggle-policy="${esc(p.id)}" data-enabled="${p.enabled ? "1" : "0"}">${p.enabled ? "Disable" : "Enable"}</button>
                  </div>
                  <span class="item-meta">
                    <span class="chip ${p.enabled ? "COMPLETED" : "FAILED"}">${p.enabled ? "enabled" : "disabled"}</span>
                    <span>trigger: ${esc(p.trigger)}</span>
                    <span>model: ${esc(p.modelRegistryId || "not set")}</span>
                    <span>remote review: ${p.allowRemoteReview ? "allowed" : "not allowed"}</span>
                  </span>
                  <span class="item-meta"><span>${esc(p.notes || "No notes")}</span></span>
                </div>`,
                    )
                    .join("")
            }
          </div>
          <form id="verificationForm" class="stack" style="margin-top: 0.6rem">
            <div class="form-grid">
              <div class="field"><label for="verificationName">Policy name</label><input id="verificationName" type="text" placeholder="e.g. Code review check" /></div>
              <div class="field"><label for="verificationTrigger">Trigger</label><select id="verificationTrigger"><option value="on_request">on_request</option><option value="on_code_change">on_code_change</option><option value="always">always</option></select></div>
              <div class="field"><label for="verificationModel">Reviewer model</label><select id="verificationModel"><option value="">No specific model</option>${modelOptions}</select></div>
              <div class="field"><label for="verificationRemote">Remote review</label><select id="verificationRemote"><option value="0">Not allowed</option><option value="1">Explicitly allowed</option></select></div>
            </div>
            <div class="form-actions"><button type="submit" class="btn sm">Add verification policy</button></div>
          </form>
        </div>

        <div class="item-card">
          <strong class="item-title">Task routing rules</strong>
          <p class="hint">Deterministic routing: gates (permissions, privacy, declared capabilities, availability, budget) run before cost/latency optimisation. No extra AI call is used.</p>
          <div class="stack">
            ${routes
              .map(
                (r) => `
              <div class="list-item">
                <div class="row spread">
                  <span class="item-title">Route: ${esc(r.taskType)} <span class="pill">${esc(r.strategy || "manual")}</span></span>
                  <div class="row">
                    <span class="chip ${r.enabled ? "COMPLETED" : "FAILED"}">${r.enabled ? "enabled" : "disabled"}</span>
                    <button type="button" class="btn sm ${r.enabled ? "" : "ghost"}" data-toggle-route="${esc(r.id)}" data-enabled="${r.enabled ? "1" : "0"}">${r.enabled ? "Disable" : "Enable"}</button>
                  </div>
                </div>
                <span class="item-meta">
                  <span>agent: ${esc(r.agentId || "none")}</span>
                  <span>model: ${esc(r.modelRegistryId || "agent default")}</span>
                  <span>requirements: ${esc(formatObjectSummary(r.requirements, "none"))}</span>
                  <span>fallbacks: ${esc((r.fallbackModelIds || []).join(", ") || "none")}</span>
                </span>
              </div>`,
              )
              .join("")}
          </div>
          <form id="routingForm" class="stack" style="margin-top: 0.6rem">
            <div class="form-grid">
              <div class="field"><label for="routeTaskType">Task type</label><input id="routeTaskType" type="text" placeholder="e.g. coding" /></div>
              <div class="field"><label for="routeAgent">Agent</label><select id="routeAgent"><option value="">None</option>${agentOptions}</select></div>
              <div class="field"><label for="routeModel">Model</label><select id="routeModel"><option value="">Agent default</option>${modelOptions}</select></div>
              <div class="field"><label for="routeStrategy">Strategy</label><select id="routeStrategy"><option value="manual">manual</option><option value="low_cost">low_cost</option><option value="low_latency">low_latency</option><option value="local_only">local_only</option><option value="privacy_restricted">privacy_restricted</option></select></div>
              <div class="field"><label for="routeMinContext">Min context tokens</label><input id="routeMinContext" type="number" min="0" step="1" placeholder="optional" /></div>
              <div class="field"><label for="routeFallback">Fallback model</label><select id="routeFallback"><option value="">None</option>${modelOptions}</select></div>
            </div>
            <div class="row">
              <label class="small"><input type="checkbox" id="routeNeedsTools" /> needs tools</label>
              <label class="small"><input type="checkbox" id="routeNeedsStructured" /> needs structured output</label>
              <label class="small"><input type="checkbox" id="routeLocalOnly" /> local only</label>
              <label class="small"><input type="checkbox" id="routePrivacy" /> privacy restricted</label>
            </div>
            <div class="form-actions"><button type="submit" class="btn sm">Add routing rule</button></div>
          </form>

          <form id="routingPreviewForm" class="stack" style="margin-top: 0.8rem">
            <strong class="field-label">Preview route (no inference)</strong>
            <div class="form-grid">
              <div class="field"><label for="previewTaskType">Task type</label><input id="previewTaskType" type="text" value="coding" /></div>
              <div class="field"><label for="previewStrategy">Strategy override</label><select id="previewStrategy"><option value="">Use rule strategy</option><option value="manual">manual</option><option value="low_cost">low_cost</option><option value="low_latency">low_latency</option><option value="local_only">local_only</option><option value="privacy_restricted">privacy_restricted</option></select></div>
              <div class="field"><label for="previewModel">Manual model override</label><select id="previewModel"><option value="">None</option>${modelOptions}</select></div>
              <div class="field"><label for="previewMinContext">Min context tokens</label><input id="previewMinContext" type="number" min="0" step="1" placeholder="optional" /></div>
            </div>
            <div class="row">
              <label class="small"><input type="checkbox" id="previewNeedsTools" /> needs tools</label>
              <label class="small"><input type="checkbox" id="previewNeedsStructured" /> needs structured output</label>
              <label class="small"><input type="checkbox" id="previewLocalOnly" /> local only</label>
              <label class="small"><input type="checkbox" id="previewPrivacy" /> privacy restricted</label>
              <label class="small"><input type="checkbox" id="previewUseEvidence" /> use recorded evidence (opt-in)</label>
            </div>
            <div class="form-actions"><button type="submit" class="btn sm primary">Preview route</button></div>
          </form>
          <div id="routingPreviewWrap">${routingPreviewHtml(state.routingPreview)}</div>
        </div>
      </div>

      <div class="item-card" style="margin-top: 0.75rem">
        <strong class="item-title">Relationship view (real stored configuration)</strong>
        <p class="hint">Connections are computed from stored registries and execution records only — no decorative or simulated links.</p>
        ${
          state.relationships
            ? `<div class="item-meta">
                <span>providers: ${state.relationships.nodes?.providers?.length || 0}</span>
                <span>models: ${state.relationships.nodes?.models?.length || 0}</span>
                <span>runtimes: ${state.relationships.nodes?.runtimes?.length || 0}</span>
                <span>agents: ${state.relationships.nodes?.agents?.length || 0}</span>
                <span>tools: ${state.relationships.nodes?.tools?.length || 0}</span>
                <span>projects: ${state.relationships.nodes?.projects?.length || 0}</span>
                <span>memories: ${state.relationships.nodes?.memories?.length || 0}</span>
                <span>tasks: ${state.relationships.nodes?.tasks?.length || 0}</span>
                <span>integrations: ${state.relationships.nodes?.integrations?.length || 0}</span>
                <span>workers: ${state.relationships.nodes?.workers?.length || 0}</span>
                <span>remote tasks: ${state.relationships.nodes?.remoteTasks?.length || 0}</span>
                <span>verification policies: ${state.relationships.nodes?.verificationPolicies?.length || 0}</span>
              </div>
              <div class="stack" style="margin-top: 0.4rem">
                ${
                  (state.relationships.links || []).length === 0
                    ? `<div class="empty-state">No stored relationships yet.</div>`
                    : (state.relationships.links || [])
                        .slice(0, 120)
                        .map(
                          (l) => `
                        <div class="list-item">
                          <span class="mono small">${esc(l.type)}: ${esc(String(l.from).slice(0, 90))} → ${esc(String(l.to).slice(0, 90))}${l.effect ? ` [${esc(l.effect)}]` : ""}${l.visibility ? ` [${esc(l.visibility)}]` : ""}${l.status ? ` [${esc(l.status)}]` : ""}</span>
                        </div>`,
                        )
                        .join("")
                }
              </div>
              ${
                (state.relationships.links || []).length > 120
                  ? `<p class="hint">Showing first 120 of ${state.relationships.links.length} links.</p>`
                  : ""
              }`
            : `<div class="empty-state">Relationship data unavailable.</div>`
        }
      </div>
    </div>`;
}

function routingPreviewHtml(preview) {
  if (!preview) return "";
  const sel = preview.selected;
  const budget = preview.budget || {};
  return `
    <div class="item-card" style="margin-top: 0.6rem" id="routingPreviewResult">
      <strong class="item-title">Routing result for "${esc(preview.taskType)}" (${esc(preview.strategy)})</strong>
      <div class="item-meta">
        <span class="chip ${sel ? "COMPLETED" : "FAILED"}">${sel ? "selected" : "no eligible model"}</span>
        <span>${esc(preview.selectionReason || "")}</span>
      </div>
      ${sel ? `<div class="item-meta"><span><strong>Selected:</strong> ${esc(sel.label)}</span><span class="mono">${esc(sel.providerId)}/${esc(sel.modelId)}</span><span class="pill">${esc(sel.category)}</span><span>${sel.price ? `$${sel.price.inputPer1M} in / $${sel.price.outputPer1M} out (${esc(sel.price.source)})` : "price unknown"}</span><span>latency: ${sel.observedLatencyMs === null ? "unknown" : Math.round(sel.observedLatencyMs) + " ms"}</span></div>` : ""}
      <div class="item-meta"><span>Budget: recorded $${Number(budget.recordedCostUsd || 0).toFixed(4)} · pending $${Number(budget.pendingCostUsd || 0).toFixed(4)} · limit ${budget.spendingLimitUsd === null || budget.spendingLimitUsd === undefined ? "none" : "$" + Number(budget.spendingLimitUsd).toFixed(4)} · unknown-cost requests ${budget.unknownCostRequests || 0}</span></div>
      ${preview.fallback ? `<div class="item-meta"><span>Fallback: ${esc(preview.fallback.label)} — ${esc(preview.fallback.reason)}</span></div>` : ""}
      ${preview.escalation ? `<div class="notice" style="margin-top:0.4rem">Escalation recommended (requires approval): <strong>${esc(preview.escalation.label)}</strong> — ${esc(preview.escalation.reason)}</div>` : ""}
      ${(() => {
        const rec = state.routingRecommendation;
        if (!rec || rec.taskType !== preview.taskType) return "";
        if (rec.recommended) {
          return `<div class="item-meta"><span>Evidence recommendation (advisory — review before adopting; defaults unchanged): <strong>${esc(rec.recommended.label)}</strong> — ${rec.recommended.measuredOutcomes} measured outcome(s), pass ${rec.recommended.passRate === null ? "unknown" : Math.round(rec.recommended.passRate * 100) + "%"}${rec.recommended.mixedOutcomes ? ", mixed outcomes" : ""}</span></div>`;
        }
        return `<div class="item-meta"><span>Evidence recommendation: insufficient recorded evidence for "${esc(rec.taskType)}" — no model recommended.</span></div>`;
      })()}
      <div class="stack" style="margin-top: 0.4rem">
        ${(preview.candidates || [])
          .map(
            (c) => `
          <div class="list-item">
            <div class="row spread">
              <span class="item-title">${esc(c.label)} <span class="pill">${esc(c.category)}</span></span>
              <span class="chip ${c.eligible ? "COMPLETED" : "FAILED"}">${c.eligible ? "eligible" : "excluded"}</span>
            </div>
            <span class="item-meta">
              <span class="mono">${esc(c.providerId)}/${esc(c.modelId)}</span>
              <span>cost score: ${c.costScoreUsd === null ? "unknown" : "$" + Number(c.costScoreUsd).toFixed(6)}</span>
              <span>latency: ${c.observedLatencyMs === null ? "unknown" : Math.round(c.observedLatencyMs) + " ms"}</span>
              ${c.evidence ? `<span>evidence: ${c.evidence.measuredOutcomes} measured outcome(s), pass ${c.evidence.passRate === null ? "unknown" : Math.round(c.evidence.passRate * 100) + "%"}${c.evidence.mixedOutcomes ? ", mixed" : ""}</span>` : ""}
              <span>tools: ${c.supportsTools === null ? "unknown" : c.supportsTools ? "yes" : "no"}</span>
              <span>structured: ${c.supportsStructuredOutput === null ? "unknown" : c.supportsStructuredOutput ? "yes" : "no"}</span>
              <span>context: ${c.contextLimit === null ? "unknown" : formatTokens(c.contextLimit)}</span>
            </span>
            ${c.excludedReasons && c.excludedReasons.length > 0 ? `<span class="item-meta"><span class="danger-text">Excluded:</span><span>${esc(c.excludedReasons.join("; "))}</span></span>` : `<span class="item-meta"><span>${esc(c.selectionNote || "eligible")}</span></span>`}
          </div>`,
          )
          .join("")}
      </div>
    </div>`;
}

function renderRegistryHostView() {
  if (state.view === "settings") renderSettings();
  else if (state.view === "models") renderModelsView();
  else if (state.view === "integrations") renderIntegrationsView();
}

function bindRegistryEvents() {
  const orchForm = document.getElementById("orchForm");
  if (orchForm) {
    orchForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const limitRaw = document.getElementById("orchSpendingLimit").value.trim();
      const perTaskRaw = document.getElementById("orchPerTaskLimit").value.trim();
      try {
        await api("/api/registry/orchestration", {
          method: "PATCH",
          body: {
            maxParallelSessions: Number(document.getElementById("orchMaxParallel").value),
            defaultTimeoutMs: Number(document.getElementById("orchTimeoutMs").value),
            spendingLimitUsd: limitRaw === "" ? null : Number(limitRaw),
            perTaskSpendingLimitUsd: perTaskRaw === "" ? null : Number(perTaskRaw),
            maxDelegationDepth: Number(document.getElementById("orchMaxDelegationDepth").value),
          },
        });
        toast("Execution and budget limits saved", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  document.querySelectorAll("[data-toggle-integration]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-toggle-integration");
      const enabled = btn.getAttribute("data-enabled") !== "1";
      try {
        await api(`/api/integrations/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: { enabled },
        });
        toast(`Integration ${enabled ? "enabled" : "disabled"}`, "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  document.querySelectorAll("[data-test-integration]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-test-integration");
      try {
        const res = await api(`/api/integrations/${encodeURIComponent(id)}/test`, {
          method: "POST",
        });
        const st = res.status;
        toast(
          `${id}: ${st.state}${st.message ? ` — ${st.message}` : ""}`,
          st.available ? "ok" : "error",
        );
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  document.querySelectorAll("[data-call-integration]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-call-integration");
      const toolInput = document.querySelector(`[data-call-tool="${id}"]`);
      const argsInput = document.querySelector(`[data-call-args="${id}"]`);
      const tool = toolInput ? toolInput.value.trim() : "";
      if (!tool) {
        toast("Enter an MCP tool name first", "error");
        return;
      }
      let args = {};
      const rawArgs = argsInput ? argsInput.value.trim() : "";
      if (rawArgs) {
        try {
          args = JSON.parse(rawArgs);
        } catch {
          toast("Tool arguments must be valid JSON", "error");
          return;
        }
      }
      try {
        const res = await api(`/api/integrations/${encodeURIComponent(id)}/call`, {
          method: "POST",
          body: { tool, arguments: args },
        });
        const first = Array.isArray(res.result?.content) ? res.result.content[0] : null;
        toast(`${tool}: ${first?.text ? String(first.text).slice(0, 160) : "ok"}`, "ok");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  document.querySelectorAll("[data-delete-integration]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-delete-integration");
      if (!window.confirm(`Delete integration "${id}"?`)) return;
      try {
        await api(`/api/integrations/${encodeURIComponent(id)}`, { method: "DELETE" });
        toast("Integration deleted", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  const integrationForm = document.getElementById("integrationForm");
  if (integrationForm) {
    integrationForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("integrationName").value.trim();
      if (!name) {
        toast("Enter an integration name", "error");
        return;
      }
      const providerId = document.getElementById("integrationProviderId").value.trim();
      try {
        await api("/api/integrations", {
          method: "POST",
          body: {
            name,
            id: document.getElementById("integrationId").value.trim() || undefined,
            kind: document.getElementById("integrationKind").value,
            transport: document.getElementById("integrationTransport").value.trim() || "none",
            endpoint: document.getElementById("integrationEndpoint").value.trim(),
            command: document.getElementById("integrationCommand").value.trim(),
            authType: document.getElementById("integrationAuthType").value.trim() || "none",
            authEnv: document.getElementById("integrationAuthEnv").value.trim() || null,
            permissions: document.getElementById("integrationPermissions").value
              ? { effect: document.getElementById("integrationPermissions").value }
              : {},
            capabilities: readTags(document.getElementById("integrationCapabilities").value),
            config: providerId ? { providerId } : {},
            enabled: true,
          },
        });
        toast("Integration added", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  document.querySelectorAll("[data-toggle-provider]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-toggle-provider");
      const enabled = btn.getAttribute("data-enabled") !== "1";
      try {
        await api(`/api/registry/providers/${encodeURIComponent(id)}`, { method: "PATCH", body: { enabled } });
        toast(`Provider ${enabled ? "enabled" : "disabled"}`, "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  document.querySelectorAll("[data-check-provider]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-check-provider");
      try {
        const data = await api(`/api/providers/${encodeURIComponent(id)}/test`, { method: "POST" });
        state.providerStatuses[id] = data;
        renderRegistryHostView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  const renderDiscoveredBoxes = () => {
    document.querySelectorAll("[data-discovered-for]").forEach((box) => {
      box.innerHTML = discoveredHtmlFor(box.getAttribute("data-discovered-for"));
    });
    bindDiscoveredAddButtons();
  };
  function bindDiscoveredAddButtons() {
    document.querySelectorAll("[data-add-discovered]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const providerId = btn.getAttribute("data-provider");
        const modelId = btn.getAttribute("data-model");
        try {
          await api("/api/registry/models", {
            method: "POST",
            body: { providerId, modelId, label: modelId },
          });
          const entry = (state.discovered[providerId]?.models || []).find((m) => m.id === modelId);
          if (entry) entry.configured = true;
          toast(`Added ${modelId} to the model registry`, "ok");
          renderDiscoveredBoxes();
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });
  }
  document.querySelectorAll("[data-discover-provider]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-discover-provider");
      state.discovered = state.discovered || {};
      try {
        state.discovered[id] = await api(`/api/providers/${encodeURIComponent(id)}/discovered-models`);
      } catch (err) {
        state.discovered[id] = { error: err.message, models: [] };
      }
      renderDiscoveredBoxes();
    });
  });
  const discoveredSearch = document.getElementById("discoveredSearch");
  if (discoveredSearch) {
    discoveredSearch.addEventListener("input", () => {
      state.discoveredSearch = discoveredSearch.value;
      document.querySelectorAll("[data-discovered-for]").forEach((box) => {
        box.innerHTML = discoveredHtmlFor(box.getAttribute("data-discovered-for"));
      });
      bindDiscoveredAddButtons();
    });
  }
  bindDiscoveredAddButtons();

  document.querySelectorAll("[data-toggle-model]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-toggle-model");
      const enabled = btn.getAttribute("data-enabled") !== "1";
      try {
        await api(`/api/registry/models/${encodeURIComponent(id)}`, { method: "PATCH", body: { enabled } });
        if (!enabled && state.chat.registryModelId === id) {
          state.chat.registryModelId = "";
        }
        toast(`Model ${enabled ? "enabled" : "disabled"}`, "ok");
        await reloadCurrentView();
        updateGlobalProviderBadge();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  document.querySelectorAll("[data-check-model]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-check-model");
      try {
        const data = await api(`/api/models/${encodeURIComponent(id)}/check`, { method: "POST" });
        state.modelChecks = state.modelChecks || {};
        state.modelChecks[id] = data.status;
        renderRegistryHostView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  document.querySelectorAll("[data-delete-model]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-delete-model");
      if (!window.confirm(`Delete model profile "${id}"? Built-in models are re-seeded on next start from .env.`)) return;
      try {
        await api(`/api/registry/models/${encodeURIComponent(id)}`, { method: "DELETE" });
        toast("Model deleted", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  document.querySelectorAll("[data-toggle-tool]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-toggle-tool");
      const enabled = btn.getAttribute("data-enabled") !== "1";
      try {
        await api(`/api/registry/tools/${encodeURIComponent(id)}`, { method: "PATCH", body: { enabled } });
        toast(`Tool ${enabled ? "enabled" : "disabled"}`, "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  document.querySelectorAll("[data-toggle-policy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-toggle-policy");
      const enabled = btn.getAttribute("data-enabled") !== "1";
      try {
        await api(`/api/registry/verification-policies/${encodeURIComponent(id)}`, { method: "PATCH", body: { enabled } });
        toast(`Verification policy ${enabled ? "enabled" : "disabled"}`, "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  document.querySelectorAll("[data-toggle-route]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-toggle-route");
      const enabled = btn.getAttribute("data-enabled") !== "1";
      try {
        await api(`/api/registry/routing-rules/${encodeURIComponent(id)}`, { method: "PATCH", body: { enabled } });
        toast(`Routing rule ${enabled ? "enabled" : "disabled"}`, "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  const providerForm = document.getElementById("providerForm");
  if (providerForm) {
    const apiKeyEnvInput = document.getElementById("provApiKeyEnv");
    const requiresKeySelect = document.getElementById("provRequiresKey");
    if (apiKeyEnvInput && requiresKeySelect) {
      apiKeyEnvInput.addEventListener("input", () => {
        if (apiKeyEnvInput.value.trim()) requiresKeySelect.value = "1";
      });
    }
    providerForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const label = document.getElementById("provLabel").value.trim();
      const baseUrl = document.getElementById("provBaseUrl").value.trim();
      const model = document.getElementById("provModel").value.trim();
      const apiKeyEnv = document.getElementById("provApiKeyEnv").value.trim();
      if (!label || !baseUrl || !model) {
        toast("Label, base URL and default model are required", "error");
        return;
      }
      if (
        apiKeyEnv &&
        (/^(sk-|sk_|gsk_|AIza|xai-|hf_|Bearer\s)/i.test(apiKeyEnv) ||
          !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv))
      ) {
        toast(
          "Enter the environment variable NAME (e.g. MY_API_KEY), not the secret key itself. Put the actual key in .env and restart ZenAgentic.",
          "error",
        );
        return;
      }
      try {
        await api("/api/registry/providers", {
          method: "POST",
          body: {
            label,
            id: document.getElementById("provId").value.trim() || undefined,
            kind: document.getElementById("provKind").value,
            category: document.getElementById("provCategory").value,
            baseUrl,
            model,
            apiKeyEnv: apiKeyEnv || undefined,
            requiresApiKey: document.getElementById("provRequiresKey").value === "1" || Boolean(apiKeyEnv),
            runtimeId: document.getElementById("provRuntime").value || null,
            description: document.getElementById("provDescription").value.trim(),
          },
        });
        toast("Provider added", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  const modelForm = document.getElementById("modelForm");
  if (modelForm) {
    modelForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const providerId = document.getElementById("modelProvider").value;
      const modelId = document.getElementById("modelModelId").value.trim();
      if (!providerId || !modelId) {
        toast("Choose a provider and enter a model id", "error");
        return;
      }
      const numOrNull = (id) => {
        const v = document.getElementById(id).value.trim();
        return v === "" ? null : Number(v);
      };
      const boolOrNull = (id) => {
        const v = document.getElementById(id).value;
        return v === "" ? null : v === "1";
      };
      try {
        await api("/api/registry/models", {
          method: "POST",
          body: {
            providerId,
            modelId,
            label: document.getElementById("modelLabel").value.trim() || undefined,
            tags: readTags(document.getElementById("modelTags").value),
            contextLimit: numOrNull("modelContextLimit"),
            outputLimit: numOrNull("modelOutputLimit"),
            supportsTools: boolOrNull("modelSupportsTools"),
            supportsStructuredOutput: boolOrNull("modelSupportsStructured"),
            supportsImageInput: boolOrNull("modelSupportsImage"),
            inputPricePer1M: numOrNull("modelInputPrice"),
            outputPricePer1M: numOrNull("modelOutputPrice"),
            runtimeId: document.getElementById("modelRuntime").value || null,
          },
        });
        toast("Model added", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  const toolForm = document.getElementById("toolForm");
  if (toolForm) {
    toolForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("toolName").value.trim();
      if (!name) {
        toast("Enter a tool name", "error");
        return;
      }
      try {
        await api("/api/registry/tools", {
          method: "POST",
          body: {
            name,
            kind: document.getElementById("toolKind").value,
            permissions: { effect: document.getElementById("toolEffect").value },
            config: {},
            description: document.getElementById("toolDescription").value.trim(),
          },
        });
        toast("Tool registered", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  const runtimeForm = document.getElementById("runtimeForm");
  if (runtimeForm) {
    runtimeForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("runtimeName").value.trim();
      if (!name) {
        toast("Enter a runtime name", "error");
        return;
      }
      try {
        await api("/api/registry/runtimes", {
          method: "POST",
          body: {
            name,
            kind: document.getElementById("runtimeKind").value,
            address: document.getElementById("runtimeAddress").value.trim(),
          },
        });
        toast("Runtime added", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  const verificationForm = document.getElementById("verificationForm");
  if (verificationForm) {
    verificationForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("verificationName").value.trim();
      if (!name) {
        toast("Enter a policy name", "error");
        return;
      }
      try {
        await api("/api/registry/verification-policies", {
          method: "POST",
          body: {
            name,
            trigger: document.getElementById("verificationTrigger").value,
            modelRegistryId: document.getElementById("verificationModel").value || null,
            allowRemoteReview: document.getElementById("verificationRemote").value === "1",
          },
        });
        toast("Verification policy added", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  const routingForm = document.getElementById("routingForm");
  if (routingForm) {
    routingForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const taskType = document.getElementById("routeTaskType").value.trim();
      if (!taskType) {
        toast("Enter a task type", "error");
        return;
      }
      const minCtx = document.getElementById("routeMinContext").value.trim();
      const fallback = document.getElementById("routeFallback").value;
      try {
        await api("/api/registry/routing-rules", {
          method: "POST",
          body: {
            taskType,
            agentId: document.getElementById("routeAgent").value || null,
            modelRegistryId: document.getElementById("routeModel").value || null,
            strategy: document.getElementById("routeStrategy").value,
            requirements: {
              needsTools: document.getElementById("routeNeedsTools").checked,
              needsStructuredOutput: document.getElementById("routeNeedsStructured").checked,
              localOnly: document.getElementById("routeLocalOnly").checked,
              privacyRestricted: document.getElementById("routePrivacy").checked,
              ...(minCtx === "" ? {} : { minContextTokens: Number(minCtx) }),
            },
            fallbackModelIds: fallback ? [fallback] : [],
          },
        });
        toast("Routing rule added", "ok");
        await reloadCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  const previewForm = document.getElementById("routingPreviewForm");
  if (previewForm) {
    previewForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const minCtx = document.getElementById("previewMinContext").value.trim();
      try {
        state.routingPreview = await api("/api/routing/select", {
          method: "POST",
          body: {
            taskType: document.getElementById("previewTaskType").value.trim() || "coding",
            ...(document.getElementById("previewStrategy").value ? { strategy: document.getElementById("previewStrategy").value } : {}),
            modelRegistryId: document.getElementById("previewModel").value || null,
            needsTools: document.getElementById("previewNeedsTools").checked,
            needsStructuredOutput: document.getElementById("previewNeedsStructured").checked,
            localOnly: document.getElementById("previewLocalOnly").checked,
            privacyRestricted: document.getElementById("previewPrivacy").checked,
            useEvidence: document.getElementById("previewUseEvidence").checked,
            ...(minCtx === "" ? {} : { minContextTokens: Number(minCtx) }),
          },
        });
        try {
          state.routingRecommendation = await api(
            `/api/routing/recommendations?taskType=${encodeURIComponent(document.getElementById("previewTaskType").value.trim() || "coding")}`,
          );
        } catch {
          state.routingRecommendation = null;
        }
        const previewWrap = document.getElementById("routingPreviewWrap");
        if (previewWrap) {
          previewWrap.innerHTML = routingPreviewHtml(state.routingPreview);
        } else {
          renderSettings();
        }
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Coding Agent (OpenCode integration)
// ---------------------------------------------------------------------------

const CODING_STATUS_LABELS = {
  starting: "Starting",
  running: "Running",
  waiting_approval: "Waiting for approval",
  completed: "Completed",
  failed: "Failed",
  interrupted: "Interrupted",
  unknown: "Unknown — needs attention",
  idle: "Idle",
};

function codingStatusClass(status) {
  if (status === "completed") return "COMPLETED";
  if (status === "failed") return "FAILED";
  if (status === "waiting_approval" || status === "interrupted" || status === "unknown") return "REVIEW";
  if (status === "running" || status === "starting") return "ACTIVE";
  return "PENDING";
}

function codingModelKey(m) {
  return `${m.providerID}::${m.id}`;
}

function stopCodingPolling() {
  if (state.coding.pollTimer !== null) {
    window.clearTimeout(state.coding.pollTimer);
    state.coding.pollTimer = null;
  }
}

function codingWorkspaceOptionsHtml() {
  const dirs = state.coding.workspaces.map((w) => w.directory);
  if (state.coding.workspaceDirectory && !dirs.includes(state.coding.workspaceDirectory)) {
    dirs.unshift(state.coding.workspaceDirectory);
  }
  if (dirs.length === 0) return `<option value="">No project directories detected</option>`;
  return dirs
    .map(
      (d) =>
        `<option value="${esc(d)}" ${d === state.coding.workspaceDirectory ? "selected" : ""}>${esc(d)}</option>`,
    )
    .join("");
}

function codingModelOptionsHtml() {
  const models = state.coding.options.models || [];
  if (models.length === 0) return `<option value="">No models available</option>`;
  const groups = new Map();
  models.forEach((m, index) => {
    const label = m.providerName || m.providerID;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push({ m, index });
  });
  let html = "";
  for (const [providerName, items] of groups) {
    html += `<optgroup label="${esc(providerName)}">`;
    for (const { m, index } of items) {
      const selected = codingModelKey(m) === state.coding.modelKey ? "selected" : "";
      html += `<option value="${index}" ${selected}>${esc(m.name)} (${esc(m.id)})${m.free ? " · free" : ""}</option>`;
    }
    html += `</optgroup>`;
  }
  return html;
}

function codingAgentOptionsHtml() {
  const agents = state.coding.options.agents || [];
  if (agents.length === 0) return `<option value="">No agents available</option>`;
  return agents
    .map(
      (a) =>
        `<option value="${esc(a.id)}" ${a.id === state.coding.agent ? "selected" : ""}>${esc(a.name)} (${esc(a.id)})</option>`,
    )
    .join("");
}

async function loadCodingOptions(directory) {
  if (!directory || !state.coding.status?.available) {
    state.coding.options = { directory: "", models: [], agents: [], defaultModel: null };
    return;
  }
  const data = await api(`/api/coding/options?directory=${encodeURIComponent(directory)}`);
  state.coding.options = data;
  const models = data.models || [];
  let chosen = models.find((m) => codingModelKey(m) === state.coding.modelKey);
  if (!chosen) {
    const def = data.defaultModel
      ? models.find(
          (m) => m.providerID === data.defaultModel.providerID && m.id === data.defaultModel.id,
        )
      : null;
    chosen = models.find((m) => m.free) || def || models[0] || null;
    state.coding.modelKey = chosen ? codingModelKey(chosen) : "";
  }
  if (!(data.agents || []).some((a) => a.id === state.coding.agent)) {
    const build = (data.agents || []).find((a) => a.id === "build");
    state.coding.agent = build?.id || data.agents?.[0]?.id || "build";
  }
}

async function loadCodingViewData() {
  stopCodingPolling();
  const [status, workspaces, sessionsResp] = await Promise.all([
    api("/api/coding/status"),
    api("/api/coding/workspaces"),
    api("/api/coding/sessions"),
  ]);
  state.coding.status = status;
  state.coding.workspaces = workspaces.workspaces || [];
  state.coding.defaultDirectory = workspaces.defaultDirectory || "";
  state.coding.sessions = sessionsResp.sessions || [];
  if (!state.coding.workspaceDirectory) {
    state.coding.workspaceDirectory =
      state.coding.defaultDirectory || state.coding.workspaces[0]?.directory || "";
  }
  if (!state.coding.activeSessionId && state.coding.sessions.length > 0) {
    state.coding.activeSessionId = state.coding.sessions[0].id;
  }
  if (status.available && state.coding.workspaceDirectory) {
    try {
      await loadCodingOptions(state.coding.workspaceDirectory);
    } catch (err) {
      state.coding.options = { directory: "", models: [], agents: [], defaultModel: null };
      toast(`Could not load models: ${err.message}`, "error");
    }
  }
  if (state.coding.activeSessionId) {
    try {
      await fetchCodingDetail(state.coding.activeSessionId, { silent: true });
    } catch (err) {
      state.coding.detailError = err.message;
      state.coding.detail = null;
    }
  }
}

async function fetchCodingDetail(id, opts = {}) {
  if (!opts.silent) state.coding.loadingDetail = true;
  try {
    const prevId = state.coding.activeSessionId;
    const data = await api(`/api/coding/sessions/${encodeURIComponent(id)}`);
    state.coding.detail = data;
    state.coding.detailError = null;
    state.coding.activeSessionId = id;
    if (prevId !== id) {
      state.coding.gitStatus = null;
      state.coding.gitDiff = null;
      state.coding.reviewerCheck = null;
    }
    if (data.session) {
      const idx = state.coding.sessions.findIndex((s) => s.id === data.session.id);
      if (idx >= 0) state.coding.sessions[idx] = { ...state.coding.sessions[idx], ...data.session };
      else state.coding.sessions.unshift(data.session);
    }
  } catch (err) {
    state.coding.detailError = err.message;
    throw err;
  } finally {
    state.coding.loadingDetail = false;
  }
}

function renderCoding() {
  const status = state.coding.status || { available: false };
  const env = status.environment;
  const rawNotFoundMessage = String(status.message || "Start OpenCode to enable the Coding Agent.");
  const notFoundTrail = rawNotFoundMessage.startsWith("OpenCode service not found.")
    ? rawNotFoundMessage.slice("OpenCode service not found.".length).trim()
    : rawNotFoundMessage;
  const statusNotice = status.available
    ? `<div class="notice info section">
        <strong>OpenCode is connected.</strong> Version ${esc(status.version || "unknown")} · found via ${esc(status.source || "service registration")}${env ? ` · ${esc(env.description)}` : ""}. Sessions are created on your existing OpenCode service and are not exposed publicly.
      </div>`
    : status.disabled
      ? `<div class="notice section">
        <strong>OpenCode integration is disabled.</strong> ${esc(status.message || "Enable it in Integrations to use Coding Agent.")}
        OpenCode itself is not modified; enable the integration to allow coding/tool requests.
      </div>`
      : `<div class="notice section">
        <strong>OpenCode service not found.</strong> ${esc(notFoundTrail || "Start OpenCode to enable the Coding Agent.")}
        ZenAgentic does not start or restart OpenCode and never copies its credentials.
      </div>`;
  viewRoot.innerHTML = `
    ${statusNotice}

    <div class="card section">
      <div class="card-head">
        <h3 class="card-title">New coding task</h3>
        <span class="pill"><span class="dot ${status.available ? "ok" : "warn"}"></span>${status.available ? "OpenCode available" : status.disabled ? "OpenCode disabled" : "OpenCode unavailable"}</span>
      </div>
      <form id="codingNewForm" class="stack">
        <div class="form-grid">
          <div class="field">
            <label for="codingWorkspace">Known project directory</label>
            <select id="codingWorkspace" ${status.available ? "" : "disabled"}>${codingWorkspaceOptionsHtml()}</select>
          </div>
          <div class="field">
            <label for="codingWorkspacePath">Workspace path (existing directory)</label>
            <div class="row">
              <input id="codingWorkspacePath" type="text" value="${esc(state.coding.workspaceDirectory)}" placeholder="/path/to/project" ${status.available ? "" : "disabled"} />
              <button type="button" id="codingLoadOptions" class="btn sm" ${status.available ? "" : "disabled"}>Load</button>
            </div>
          </div>
          <div class="field">
            <label for="codingModel">Model</label>
            <select id="codingModel" ${status.available ? "" : "disabled"}>${codingModelOptionsHtml()}</select>
          </div>
          <div class="field">
            <label for="codingAgent">Agent</label>
            <select id="codingAgent" ${status.available ? "" : "disabled"}>${codingAgentOptionsHtml()}</select>
          </div>
        </div>
        <div class="field">
          <label for="codingPrompt">Task prompt</label>
          <textarea id="codingPrompt" rows="3" placeholder="e.g. Read src/math.js and test/math.test.js, find the bug, fix it, and run npm test." ${status.available ? "" : "disabled"}></textarea>
        </div>
        <div class="form-actions">
          <button id="codingStartBtn" type="submit" class="btn primary" ${status.available ? "" : "disabled"}>Start coding session</button>
          <span class="hint">File edits and shell commands pause for your approval. Read/search and git status/diff are allowed inside the selected workspace only.</span>
        </div>
      </form>
    </div>

    <div class="grid two-col section">
      <div class="card">
        <h3 class="card-title">Saved coding sessions</h3>
        <div id="codingSessionsList"></div>
      </div>
      <div class="card">
        <h3 class="card-title">Tool permission policy</h3>
        <ul class="policy-list">
          <li><strong>Allowed:</strong> read, search (glob/grep), <code>git status</code>, <code>git diff</code>, <code>git log</code>, <code>git show</code> inside the selected workspace.</li>
          <li><strong>Approval required:</strong> file edits, shell commands (including tests), <code>.env</code> or other sensitive file reads, web fetches/searches.</li>
          <li><strong>Blocked by default:</strong> access outside the workspace (external-directory reads/edits are denied by OpenCode; approval requests referencing outside paths are server-blocked), subagents, browser, skill execution, image generation (may cost money), Code Mode execution.</li>
          <li><strong>Never offered:</strong> “Allow always” — approvals apply once. Destructive commands are flagged in the approval card. Shell is not an OS sandbox: approval blocks obvious outside-path references, but for hard isolation run in a VM/container.</li>
        </ul>
      </div>
    </div>

    <div id="codingSessionArea"></div>
  `;

  bindCodingPageEvents();
  renderCodingSessionsList();
  bindCodingSessionListEvents();
  renderCodingSessionArea();
}

function bindCodingPageEvents() {
  const workspaceSelect = document.getElementById("codingWorkspace");
  const workspacePath = document.getElementById("codingWorkspacePath");
  const modelSelect = document.getElementById("codingModel");
  const agentSelect = document.getElementById("codingAgent");
  const loadBtn = document.getElementById("codingLoadOptions");
  const form = document.getElementById("codingNewForm");

  const reloadOptionsForPath = async () => {
    const dir = workspacePath.value.trim();
    if (!dir) return;
    state.coding.workspaceDirectory = dir;
    try {
      await loadCodingOptions(dir);
      modelSelect.innerHTML = codingModelOptionsHtml();
      agentSelect.innerHTML = codingAgentOptionsHtml();
    } catch (err) {
      toast(`Could not load models: ${err.message}`, "error");
    }
  };

  if (workspaceSelect) {
    workspaceSelect.addEventListener("change", async () => {
      if (!workspaceSelect.value) return;
      workspacePath.value = workspaceSelect.value;
      await reloadOptionsForPath();
    });
  }
  if (loadBtn) {
    loadBtn.addEventListener("click", () => void reloadOptionsForPath());
  }
  if (modelSelect) {
    modelSelect.addEventListener("change", () => {
      const model = state.coding.options.models[Number(modelSelect.value)];
      if (model) state.coding.modelKey = codingModelKey(model);
    });
  }
  if (agentSelect) {
    agentSelect.addEventListener("change", () => {
      state.coding.agent = agentSelect.value;
    });
  }
  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (state.coding.busy) return;
      const directory = workspacePath.value.trim();
      const promptText = document.getElementById("codingPrompt").value.trim();
      const model =
        state.coding.options.models[Number(document.getElementById("codingModel").value)];
      if (!directory) {
        toast("Choose a project directory first.", "error");
        return;
      }
      if (!model) {
        toast("No model available for this workspace.", "error");
        return;
      }
      if (!promptText) {
        toast("Enter a coding task prompt.", "error");
        return;
      }
      const btn = document.getElementById("codingStartBtn");
      state.coding.busy = true;
      if (btn) {
        btn.disabled = true;
        btn.textContent = "Starting…";
      }
      try {
        const created = await api("/api/coding/sessions", {
          method: "POST",
          body: {
            directory,
            providerID: model.providerID,
            modelId: model.id,
            agent: document.getElementById("codingAgent").value || state.coding.agent,
            prompt: promptText,
          },
        });
        state.coding.activeSessionId = created.id;
        state.coding.detail = null;
        document.getElementById("codingPrompt").value = "";
        const list = await api("/api/coding/sessions");
        state.coding.sessions = list.sessions || [];
        await fetchCodingDetail(created.id);
        renderCodingSessionsList();
        bindCodingSessionListEvents();
        renderCodingSessionArea();
        scheduleCodingPoll();
        toast("Coding session started", "ok");
        const area = document.getElementById("codingSessionArea");
        if (area && typeof area.scrollIntoView === "function") {
          area.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      } catch (err) {
        toast(`Could not start coding session: ${err.message}`, "error");
      } finally {
        state.coding.busy = false;
        const b = document.getElementById("codingStartBtn");
        if (b) {
          b.disabled = false;
          b.textContent = "Start coding session";
        }
      }
    });
  }
}

function renderCodingSessionsList() {
  const el = document.getElementById("codingSessionsList");
  if (!el) return;
  const sessions = state.coding.sessions || [];
  if (sessions.length === 0) {
    el.innerHTML = `<div class="empty-state"><strong>No coding sessions yet</strong>Start a task above and it will be saved here so you can resume it later.</div>`;
    return;
  }
  el.innerHTML = `<div class="list">${sessions
    .map(
      (s) => `
      <div class="list-item clickable ${s.id === state.coding.activeSessionId ? "selected" : ""}" data-coding-session="${esc(s.id)}" role="button" tabindex="0">
        <div class="row spread">
          <span class="item-title">${esc(s.title)}</span>
          <span class="chip ${codingStatusClass(s.status)}">${esc(CODING_STATUS_LABELS[s.status] || s.status)}</span>
        </div>
        <span class="item-meta"><span class="mono">${esc(s.directory)}</span></span>
        <span class="item-meta"><span>${esc(s.agent)}</span><span>${esc(s.providerId)}/${esc(s.modelId)}</span><span>${esc(formatDate(s.updatedAt))}</span></span>
      </div>`,
    )
    .join("")}</div>`;
}

function bindCodingSessionListEvents() {
  document.querySelectorAll("[data-coding-session]").forEach((el) => {
    const open = async () => {
      const id = el.getAttribute("data-coding-session");
      try {
        await fetchCodingDetail(id);
        renderCodingSessionsList();
        bindCodingSessionListEvents();
        renderCodingSessionArea();
        scheduleCodingPoll();
      } catch (err) {
        toast(`Could not load coding session: ${err.message}`, "error");
      }
    };
    el.addEventListener("click", () => void open());
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        void open();
      }
    });
  });
}

function summarizeToolInput(tool) {
  const input = tool.input;
  if (typeof input === "string") return input;
  if (input && typeof input === "object") {
    if (typeof input.command === "string") return `$ ${input.command}`;
    if (typeof input.path === "string") return input.path;
    if (typeof input.pattern === "string") return input.pattern;
    if (typeof input.query === "string") return input.query;
  }
  const text = JSON.stringify(input ?? {});
  return text.length > 140 ? `${text.slice(0, 140)}…` : text;
}

function codingMessageHtml(m) {
  if (m.role === "user") {
    return `<div class="msg user"><span class="meta">You</span><span>${esc(m.text)}</span></div>`;
  }
  if (m.role === "assistant") {
    const tools = (m.tools || []).map((t) => {
      const cls = t.status === "error" ? "FAILED" : t.status === "completed" ? "COMPLETED" : "ACTIVE";
      return `
        <div class="tool-card ${t.status === "error" ? "tool-error" : ""}">
          <div class="row spread">
            <span><strong>${esc(t.name)}</strong> <span class="chip ${cls}">${esc(t.status)}</span></span>
            <span class="mono small muted">${esc(summarizeToolInput(t))}</span>
          </div>
          ${t.output ? `<details ${t.status === "error" ? "open" : ""}><summary>Output</summary><pre class="code-block">${esc(t.output)}</pre></details>` : ""}
          ${t.error ? `<pre class="code-block error-block">${esc(t.error)}</pre>` : ""}
        </div>`;
    }).join("");
    const text = m.text
      ? `<div class="msg assistant"><span class="meta">Assistant${m.cost ? ` · $${Number(m.cost).toFixed(4)}` : ""}</span><span>${esc(m.text)}</span></div>`
      : "";
    return `<div class="coding-turn">${tools}${text}</div>`;
  }
  if (m.role === "shell") {
    return `
      <div class="tool-card">
        <div class="row spread">
          <span><strong>shell</strong> <span class="chip ${m.status === "exited" ? "COMPLETED" : m.status === "running" ? "ACTIVE" : "FAILED"}">${esc(m.status)}${m.exit !== null && m.exit !== undefined ? ` · exit ${esc(m.exit)}` : ""}</span></span>
          <span class="mono small muted">$ ${esc(m.command)}</span>
        </div>
        ${m.output ? `<pre class="code-block">${esc(m.output)}</pre>` : ""}
      </div>`;
  }
  if (m.role === "idle") {
    const cls = m.outcome === "succeeded" ? "COMPLETED" : m.outcome === "failed" ? "FAILED" : "REVIEW";
    return `<div class="coding-idle">Session turn outcome: <span class="chip ${cls}">${esc(m.outcome)}</span>${m.error ? ` <span class="small muted">${esc(JSON.stringify(m.error).slice(0, 240))}</span>` : ""}</div>`;
  }
  if (m.role === "system" || m.role === "synthetic") {
    return `<div class="small muted coding-note">${esc(m.description || m.text || m.role)}</div>`;
  }
  return "";
}

function permissionFilesHtml(permission) {
  const files = permission.metadata && Array.isArray(permission.metadata.files) ? permission.metadata.files : [];
  if (files.length === 0) return "";
  return files
    .map((f) => {
      const file = f.file || f.path || "file";
      const patch = f.patch || "";
      return `
        <details open>
          <summary>Proposed change to <code>${esc(file)}</code>${f.additions !== undefined ? ` (+${esc(f.additions)} −${esc(f.deletions)})` : ""}</summary>
          <pre class="code-block">${esc(patch)}</pre>
        </details>`;
    })
    .join("");
}

function codingPermissionsHtml(permissions) {
  if (!permissions || permissions.length === 0) return "";
  return `
    <div class="card section permission-card">
      <div class="card-head">
        <h3 class="card-title">Approval required (${permissions.length})</h3>
        <span class="pill"><span class="dot warn"></span>Waiting for you</span>
      </div>
      <div class="stack">
        ${permissions
          .map(
            (p) => `
          <div class="permission-item ${p.risk === "high" || p.blocked ? "high-risk" : ""}">
            <div class="row spread">
              <span class="item-title">${esc(p.action)}</span>
              <span class="chip ${p.risk === "high" || p.blocked ? "FAILED" : "REVIEW"}">${p.blocked ? "Blocked" : p.risk === "high" ? "High risk" : "Needs approval"}</span>
            </div>
            <div class="mono small">${esc((p.resources || []).join(", ") || "(no resource)")}</div>
            ${p.riskReason ? `<div class="small ${p.risk === "high" || p.blocked ? "danger-text" : "muted"}">${esc(p.riskReason)}</div>` : ""}
            ${p.message ? `<div class="small muted">${esc(p.message)}</div>` : ""}
            ${permissionFilesHtml(p)}
            <div class="item-actions">
              <button type="button" class="btn sm primary" data-perm-decision="once" data-perm-id="${esc(p.id)}" ${p.blocked ? `disabled title="Approval blocked by workspace policy"` : ""}>${p.blocked ? "Approval blocked" : "Approve once"}</button>
              <button type="button" class="btn sm danger" data-perm-decision="reject" data-perm-id="${esc(p.id)}">Reject</button>
            </div>
          </div>`,
          )
          .join("")}
      </div>
    </div>`;
}

function reviewDiffKey(diff) {
  return JSON.stringify(
    (diff || []).map((d) => [
      d.file || "",
      d.status || "",
      Number(d.additions || 0),
      Number(d.deletions || 0),
      d.patch || "",
    ]),
  );
}

function codingDiffEntriesHtml(diff, emptyText) {
  if (!diff || diff.length === 0) {
    return `<div class="empty-state">${esc(emptyText)}</div>`;
  }
  return diff
    .map(
      (d) => `
      <div class="diff-entry">
        <div class="row spread">
          <span class="item-title mono">${esc(d.file)}</span>
          <span class="item-meta small muted">${esc(d.status)} · +${esc(d.additions)} −${esc(d.deletions)}</span>
        </div>
        <pre class="code-block">${esc(d.patch || "")}</pre>
      </div>`,
    )
    .join("");
}

function codingChecksHtml(review) {
  if (!review || !review.checksRanAt) {
    return `<div class="empty-state"><strong>Deterministic checks not run yet</strong>Run deterministic checks to execute the workspace's available test/typecheck/lint scripts. An independent model review can only be requested after deterministic checks.</div>`;
  }
  const checks = review.checks || [];
  if (checks.length === 0) {
    return `<div class="empty-state"><strong>No deterministic checks available</strong>No test, typecheck or lint script was found in the workspace package.json (checks ran at ${esc(formatDate(review.checksRanAt))}).</div>`;
  }
  return `
    <div class="small muted" style="margin-bottom:0.4rem">Checks ran at ${esc(formatDate(review.checksRanAt))} · overall status: <strong>${esc(review.checksStatus)}</strong></div>
    <div class="stack">
      ${checks
        .map((c) => {
          const cls = c.status === "passed" ? "COMPLETED" : "FAILED";
          return `
          <div class="item-card">
            <div class="row spread">
              <span class="item-title mono">${esc(c.command)}</span>
              <span class="chip ${cls}">${esc(c.status)}</span>
            </div>
            <span class="item-meta">
              <span>exit code: ${esc(c.exitCode === null ? "none" : c.exitCode)}</span>
              <span>${esc(c.durationMs)} ms</span>
              ${c.timedOut ? `<span>timed out</span>` : ""}
              ${c.outputTruncated ? `<span>output truncated</span>` : ""}
              <span>ran ${esc(formatDate(c.ranAt))}</span>
            </span>
            <pre class="code-block">${esc(c.output || "(no output)")}</pre>
          </div>`;
        })
        .join("")}
    </div>`;
}

function codingModelReviewHtml(detail, review, hasChecks) {
  const reviewer = detail.reviewer || {
    configured: false,
    message: "No reviewer configured: enable a verification policy with a reviewer model in Settings.",
  };
  const busy = state.coding.reviewBusy === "model";
  if (!reviewer.configured) {
    const msg = String(reviewer.message || "No reviewer configured.");
    const plain = /^No reviewer configured/i.test(msg);
    const rest = plain ? msg.replace(/^No reviewer configured:\s*/i, "") : msg;
    return `
      <div class="notice" id="codingReviewerNotice">
        <strong>${plain ? "No reviewer configured." : "Reviewer unavailable."}</strong> ${esc(rest)}
      </div>
      ${review?.modelReview ? codingModelReviewResultHtml(review.modelReview) : ""}`;
  }
  const modelReview = review?.modelReview || null;
  const check = state.coding.reviewerCheck;
  const checkMatches = check && check.modelRegistryId === reviewer.modelRegistryId ? check : null;
  const checkBusy = state.coding.reviewBusy === "reviewer-check";
  const modelState = [
    reviewer.modelEnabled === false ? "model disabled" : null,
    reviewer.verifiedChat ? "verified chat: yes" : "verified chat: no",
    reviewer.lastVerifiedAt ? `last verified ${formatDate(reviewer.lastVerifiedAt)}` : null,
  ].filter(Boolean).join(" · ");
  const checkHtml = checkMatches
    ? `<div class="notice" style="margin-top:0.35rem">
        <strong>Reviewer connection check: ${esc(statusLabel(checkMatches.status.status))}</strong>
        <div class="item-meta">
          <span class="status ${esc(checkMatches.status.status)}">${esc(statusLabel(checkMatches.status.status))}</span>
          <span>network: ${checkMatches.status.connected ? "reachable" : "not reachable"}</span>
          <span>credentials: ${checkMatches.status.status === "unconfigured" ? "not configured" : checkMatches.status.authenticated ? "accepted" : "not accepted"}</span>
          <span>model ${esc(reviewer.modelId)}: ${checkMatches.status.modelAvailable === true ? "listed" : checkMatches.status.modelAvailable === false ? "not listed" : "not checked"}</span>
          <span>inference: not tested by this check</span>
        </div>
        <div class="small muted">${esc(checkMatches.status.message || "")}</div>
      </div>`
    : "";
  return `
    <div class="row spread" style="align-items:flex-start;gap:0.6rem">
      <div>
        <strong>Independent model review</strong>
        <div class="small muted">${esc(reviewer.message || "")}${modelState ? ` · ${esc(modelState)}` : ""}</div>
      </div>
      <div class="row">
        ${reviewer.modelRegistryId ? `<button type="button" class="btn sm" id="codingReviewerCheckBtn" ${state.coding.reviewBusy ? "disabled" : ""}>${checkBusy ? "Checking…" : "Check reviewer connection"}</button>` : ""}
        <button type="button" class="btn sm" id="codingModelReviewBtn" ${!hasChecks || state.coding.reviewBusy ? "disabled" : ""}>${busy ? "Reviewing…" : "Request independent model review"}</button>
      </div>
    </div>
    ${checkHtml}
    <p class="hint">Explicit request only — never runs automatically. Sends the changed-files diff and deterministic check results to <span class="mono">${esc(reviewer.providerId)}/${esc(reviewer.modelId)}</span>${reviewer.locationClass && reviewer.locationClass !== "local" ? ` (${esc(reviewer.locationClass)}; remote review explicitly allowed)` : ""}. The reviewer cannot edit files or change check results; its report is separate from the authoritative deterministic checks.${!hasChecks ? " Run deterministic checks first." : ""}</p>
    ${modelReview ? codingModelReviewResultHtml(modelReview) : `<div class="small muted">No model review requested yet.</div>`}`;
}

function codingModelReviewResultHtml(mr) {
  const meta = `<span class="item-meta"><span>policy: ${esc(mr.policyName || mr.policyId)}</span><span>reviewer: <span class="mono">${esc(mr.providerId)}/${esc(mr.modelId)}</span></span><span>completed ${esc(formatDate(mr.completedAt))}</span>${mr.estimatedCostUsd !== null && mr.estimatedCostUsd !== undefined ? `<span>estimated cost $${Number(mr.estimatedCostUsd).toFixed(4)}</span>` : ""}</span>`;
  if (mr.status === "failed") {
    return `<div class="notice" style="margin-top:0.5rem"><strong>Model review failed.</strong> ${esc(mr.error || "Unknown error")}${meta}</div>`;
  }
  if (mr.status === "invalid") {
    return `
      <div class="notice" style="margin-top:0.5rem">
        <strong>Review response rejected.</strong> ${esc(mr.error || "Response did not meet the evidence requirements")}${meta}
        ${mr.rawReport ? `<details><summary>Raw reviewer response (not accepted as findings)</summary><pre class="code-block">${esc(mr.rawReport)}</pre></details>` : ""}
      </div>`;
  }
  const issues = mr.issues || [];
  return `
    <div class="item-card" style="margin-top:0.5rem">
      <div class="row spread">
        <strong class="item-title">Review report <span class="chip COMPLETED">complete</span></strong>
      </div>
      ${meta}
      <div style="margin-top:0.4rem">${esc(mr.summary || "")}</div>
      ${
        issues.length === 0
          ? `<div class="small muted" style="margin-top:0.4rem">No specific issues reported with evidence.</div>`
          : `<ul class="policy-list" style="margin-top:0.4rem">${issues
              .map(
                (i) => `<li><strong>[${esc(i.severity)}]</strong> ${esc(i.description)}<div class="mono small muted">Evidence: ${esc(i.evidence)}</div></li>`,
              )
              .join("")}</ul>`
      }
      ${mr.rawReport ? `<details><summary>Raw reviewer response</summary><pre class="code-block">${esc(mr.rawReport)}</pre></details>` : ""}
    </div>`;
}

function codingDiffHtml(detail) {
  const oc = detail.opencode;
  const stored = detail.session;
  const review = detail.review || stored.review || null;
  const hasChecks = Boolean(review && review.checksRanAt);
  const liveDiff = oc.diff || [];
  const snapshotDiff = hasChecks ? review.changedFiles || [] : liveDiff;
  const staleSnapshot = hasChecks && reviewDiffKey(snapshotDiff) !== reviewDiffKey(liveDiff);
  const gitStatus = state.coding.gitStatus;
  const gitDiff = state.coding.gitDiff;
  const busy = state.coding.reviewBusy === "checks";
  return `
    <div class="card section" id="codingReviewCard">
      <div class="card-head">
        <div>
          <h3 class="card-title">Task review: changed files, test results &amp; review state</h3>
          <div class="small muted">Changed files (${snapshotDiff.length})${hasChecks ? ` · snapshot at deterministic check ${esc(formatDate(review.diffCheckedAt || review.checksRanAt))}` : " · current session diff"}</div>
        </div>
        <div class="row">
          <button type="button" class="btn sm primary" id="codingRunChecksBtn" ${state.coding.reviewBusy ? "disabled" : ""}>${busy ? "Running checks…" : "Run deterministic checks"}</button>
          <button type="button" class="btn sm" id="codingGitStatusBtn">Git status</button>
          <button type="button" class="btn sm" id="codingGitDiffBtn">Git diff</button>
        </div>
      </div>

      ${staleSnapshot ? `<div class="notice" style="margin-bottom:0.5rem"><strong>Outdated snapshot.</strong> Current session changed files differ from the snapshot tested above. Run deterministic checks again before requesting a model review.</div>` : ""}

      <h4 class="field-label">Changed files (${snapshotDiff.length})</h4>
      ${codingDiffEntriesHtml(snapshotDiff, "No file changes recorded by this session yet.")}

      <h4 class="field-label" style="margin-top:0.7rem">Deterministic checks</h4>
      ${codingChecksHtml(review)}

      <h4 class="field-label" style="margin-top:0.7rem">Model review</h4>
      ${codingModelReviewHtml(detail, review, hasChecks)}

      ${
        gitStatus
          ? `<div class="git-result">
              <h4 class="field-label">Git status</h4>
              ${
                gitStatus.length === 0
                  ? `<div class="small muted">Working tree is clean.</div>`
                  : `<div class="list">${gitStatus
                      .map(
                        (s) =>
                          `<div class="list-item"><span class="mono small">${esc(s.status)} ${esc(s.file)} (+${esc(s.additions)} −${esc(s.deletions)})</span></div>`,
                      )
                      .join("")}</div>`
              }
            </div>`
          : ""
      }
      ${
        gitDiff
          ? `<div class="git-result">
              <h4 class="field-label">Git diff (${esc(state.coding.gitDiffMode)})</h4>
              ${
                gitDiff.length === 0
                  ? `<div class="small muted">No git diff output.</div>`
                  : gitDiff
                      .map(
                        (d) =>
                          `<div class="diff-entry"><div class="item-title mono">${esc(d.file)}</div><pre class="code-block">${esc(d.patch || "")}</pre></div>`,
                      )
                      .join("")
              }
            </div>`
          : ""
      }
    </div>`;
}

function codingSessionAreaHtml() {
  if (!state.coding.activeSessionId) {
    return `<div class="card"><div class="empty-state"><strong>No coding session selected</strong>Start a new coding task above or select a saved session to resume it.</div></div>`;
  }
  if (state.coding.detailError && !state.coding.detail) {
    return `<div class="card"><div class="notice">Could not load coding session: ${esc(state.coding.detailError)}</div></div>`;
  }
  const detail = state.coding.detail;
  if (!detail) {
    return `<div class="card"><p class="muted">Loading coding session…</p></div>`;
  }
  const oc = detail.opencode;
  const stored = detail.session;
  const status = oc.status;
  const label = CODING_STATUS_LABELS[status] || status;
  const canCancel = oc.active || status === "running" || status === "waiting_approval";
  const modelLabel = oc.model
    ? `${oc.model.providerID || ""}/${oc.model.id || ""}`
    : `${stored.providerId}/${stored.modelId}`;
  const tokens = oc.tokens || {};
  const outcomeBanner =
    oc.unavailable
      ? `<div class="notice"><strong>OpenCode session unavailable.</strong> ${esc(oc.unavailableReason || "The OpenCode session no longer exists; stored metadata is shown and the session cannot be resumed.")}</div>`
      : status === "completed"
        ? `<div class="notice info">Final outcome: <strong>Completed</strong> (OpenCode outcome: ${esc(oc.outcome || "succeeded")}).</div>`
        : status === "failed"
          ? `<div class="notice">Final outcome: <strong>Failed</strong>. Check the transcript and error output below.</div>`
          : status === "interrupted"
            ? `<div class="notice">Final outcome: <strong>Interrupted / not running</strong>${oc.outcome === "interrupted" ? " (cancelled or interrupted)" : ""}.${status !== "interrupted" ? "" : ""}</div>`
            : status === "unknown"
              ? `<div class="notice">Session state is <strong>unknown</strong> — OpenCode could not confirm whether it is still running. Refresh to retry; it is not shown as live.</div>`
              : "";
  return `
    <div class="card section">
      <div class="card-head">
        <div>
          <h3 class="card-title" style="margin-bottom: 0.2rem">Coding session</h3>
          <div class="item-title">${esc(oc.title || stored.title)}</div>
        </div>
        <div class="row">
          <span class="chip ${codingStatusClass(status)}" id="codingLiveStatus">${esc(label)}</span>
          <button type="button" class="btn sm" id="codingRefreshBtn">Refresh</button>
          <button type="button" class="btn sm danger" id="codingCancelBtn" ${canCancel ? "" : "disabled"}>Cancel run</button>
        </div>
      </div>
      <dl class="kv">
        <dt>Session id</dt><dd class="mono">${esc(stored.id)}</dd>
        <dt>Workspace</dt><dd class="mono">${esc(stored.directory)}</dd>
        <dt>Agent</dt><dd>${esc(oc.agent || stored.agent)}</dd>
        <dt>Model</dt><dd class="mono">${esc(modelLabel)}</dd>
        <dt>Cost / tokens</dt><dd>$${Number(oc.cost || 0).toFixed(4)} · input ${formatTokens(tokens.input)} · output ${formatTokens(tokens.output)} · reasoning ${formatTokens(tokens.reasoning)}</dd>
        <dt>Last checked</dt><dd class="small muted">${esc(formatDate(oc.checkedAt))} · active: ${oc.active ? "yes" : "no"}</dd>
      </dl>
      ${outcomeBanner ? `<div style="margin-top: 0.6rem">${outcomeBanner}</div>` : ""}
    </div>

    ${codingPermissionsHtml(oc.permissions)}

    <div class="card section">
      <div class="card-head">
        <h3 class="card-title">Progress &amp; tool execution (${oc.messages.length})</h3>
        ${["running", "waiting_approval", "starting"].includes(status) ? `<span class="pill"><span class="dot checking"></span>Live · refreshing every 1.5s</span>` : ""}
      </div>
      <div class="coding-transcript">
        ${oc.messages.length === 0 ? `<div class="empty-state">${oc.unavailable ? "OpenCode transcript unavailable — the session no longer exists." : "No messages yet."}</div>` : oc.messages.map(codingMessageHtml).join("")}
      </div>
    </div>

    ${codingDiffHtml(detail)}

    ${
      oc.unavailable
        ? `<div class="notice">This session cannot be resumed because its OpenCode session no longer exists. Start a new coding session instead.</div>`
        : `<form id="codingFollowupForm" class="composer">
      <textarea id="codingFollowup" rows="2" placeholder="Send a follow-up message to continue or resume this session…"></textarea>
      <button id="codingFollowupBtn" type="submit" class="btn primary">Send</button>
    </form>`
    }
  `;
}

function renderCodingSessionArea() {
  const el = document.getElementById("codingSessionArea");
  if (!el) return;
  const active = document.activeElement;
  const draft = active && active.id === "codingFollowup" ? active.value : null;
  el.innerHTML = codingSessionAreaHtml();
  if (draft !== null) {
    const input = document.getElementById("codingFollowup");
    if (input) {
      input.value = draft;
      input.focus();
    }
  }
  bindCodingSessionEvents();
}

function bindCodingSessionEvents() {
  const sessionId = state.coding.activeSessionId;
  if (!sessionId) return;

  document.querySelectorAll("[data-perm-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const permId = btn.getAttribute("data-perm-id");
      const decision = btn.getAttribute("data-perm-decision");
      btn.disabled = true;
      try {
        await api(
          `/api/coding/sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(permId)}`,
          { method: "POST", body: { decision } },
        );
        toast(decision === "once" ? "Approved once" : "Rejected", "ok");
        await fetchCodingDetail(sessionId, { silent: true });
        await refreshInboxBadge();
        renderCodingSessionsList();
        bindCodingSessionListEvents();
        renderCodingSessionArea();
        scheduleCodingPoll();
      } catch (err) {
        toast(`Permission reply failed: ${err.message}`, "error");
        btn.disabled = false;
      }
    });
  });

  const cancelBtn = document.getElementById("codingCancelBtn");
  if (cancelBtn) {
    cancelBtn.addEventListener("click", async () => {
      cancelBtn.disabled = true;
      try {
        const result = await api(
          `/api/coding/sessions/${encodeURIComponent(sessionId)}/interrupt`,
          { method: "POST" },
        );
        toast(
          result.interrupted
            ? `Interrupted${result.rejectedPermissions ? `, rejected ${result.rejectedPermissions} pending approval(s)` : ""}`
            : "Nothing was running",
          "ok",
        );
        await fetchCodingDetail(sessionId, { silent: true });
        await refreshInboxBadge();
        renderCodingSessionsList();
        bindCodingSessionListEvents();
        renderCodingSessionArea();
        scheduleCodingPoll();
      } catch (err) {
        toast(`Cancel failed: ${err.message}`, "error");
        cancelBtn.disabled = false;
      }
    });
  }

  const refreshBtn = document.getElementById("codingRefreshBtn");
  if (refreshBtn) {
    refreshBtn.addEventListener("click", async () => {
      try {
        await fetchCodingDetail(sessionId, { silent: true });
        renderCodingSessionsList();
        bindCodingSessionListEvents();
        renderCodingSessionArea();
        scheduleCodingPoll();
      } catch (err) {
        toast(`Refresh failed: ${err.message}`, "error");
      }
    });
  }

  const gitStatusBtn = document.getElementById("codingGitStatusBtn");
  if (gitStatusBtn) {
    gitStatusBtn.addEventListener("click", async () => {
      try {
        const data = await api(
          `/api/coding/sessions/${encodeURIComponent(sessionId)}/git/status`,
        );
        state.coding.gitStatus = data.status || [];
        renderCodingSessionArea();
      } catch (err) {
        toast(`Git status failed: ${err.message}`, "error");
      }
    });
  }

  const gitDiffBtn = document.getElementById("codingGitDiffBtn");
  if (gitDiffBtn) {
    gitDiffBtn.addEventListener("click", async () => {
      try {
        const data = await api(
          `/api/coding/sessions/${encodeURIComponent(sessionId)}/git/diff?mode=working`,
        );
        state.coding.gitDiff = data.diff || [];
        state.coding.gitDiffMode = data.mode || "working";
        renderCodingSessionArea();
      } catch (err) {
        toast(`Git diff failed: ${err.message}`, "error");
      }
    });
  }

  const runChecksBtn = document.getElementById("codingRunChecksBtn");
  if (runChecksBtn) {
    runChecksBtn.addEventListener("click", async () => {
      if (state.coding.reviewBusy) return;
      state.coding.reviewBusy = "checks";
      renderCodingSessionArea();
      try {
        const result = await api(
          `/api/coding/sessions/${encodeURIComponent(sessionId)}/checks`,
          { method: "POST" },
        );
        await fetchCodingDetail(sessionId, { silent: true });
        state.coding.detail = { ...(state.coding.detail || {}), review: result.review, reviewer: result.reviewer };
        toast(
          result.review.checksStatus === "none"
            ? "No deterministic checks available"
            : `Deterministic checks: ${result.review.checksStatus}`,
          result.review.checksStatus === "failed" ? "error" : "ok",
        );
      } catch (err) {
        toast(`Deterministic checks failed to run: ${err.message}`, "error");
      } finally {
        state.coding.reviewBusy = null;
        renderCodingSessionsList();
        bindCodingSessionListEvents();
        renderCodingSessionArea();
        scheduleCodingPoll();
      }
    });
  }

  const reviewerCheckBtn = document.getElementById("codingReviewerCheckBtn");
  if (reviewerCheckBtn) {
    reviewerCheckBtn.addEventListener("click", async () => {
      if (state.coding.reviewBusy) return;
      const reviewer = state.coding.detail?.reviewer;
      const modelRegistryId = reviewer?.modelRegistryId;
      if (!modelRegistryId) return;
      state.coding.reviewBusy = "reviewer-check";
      renderCodingSessionArea();
      try {
        const data = await api(`/api/models/${encodeURIComponent(modelRegistryId)}/check`, {
          method: "POST",
        });
        state.coding.reviewerCheck = { modelRegistryId, status: data.status };
        toast(`Reviewer connection: ${statusLabel(data.status?.status)}`, data.status?.connected ? "ok" : "error");
      } catch (err) {
        toast(`Reviewer connection check failed: ${err.message}`, "error");
      } finally {
        state.coding.reviewBusy = null;
        renderCodingSessionArea();
      }
    });
  }

  const modelReviewBtn = document.getElementById("codingModelReviewBtn");
  if (modelReviewBtn) {
    modelReviewBtn.addEventListener("click", async () => {
      if (state.coding.reviewBusy) return;
      state.coding.reviewBusy = "model";
      renderCodingSessionArea();
      try {
        const result = await api(
          `/api/coding/sessions/${encodeURIComponent(sessionId)}/model-review`,
          { method: "POST" },
        );
        await fetchCodingDetail(sessionId, { silent: true });
        state.coding.detail = {
          ...(state.coding.detail || {}),
          review: result.review,
          reviewer: result.reviewer,
        };
        const status = result.review?.modelReview?.status;
        toast(
          status === "complete" ? "Model review completed" : `Model review ${status || "finished"}`,
          status === "complete" ? "ok" : "error",
        );
      } catch (err) {
        try {
          await fetchCodingDetail(sessionId, { silent: true });
        } catch {
          /* keep the error toast */
        }
        toast(`Model review failed: ${err.message}`, "error");
      } finally {
        state.coding.reviewBusy = null;
        renderCodingSessionsList();
        bindCodingSessionListEvents();
        renderCodingSessionArea();
        scheduleCodingPoll();
      }
    });
  }

  const followForm = document.getElementById("codingFollowupForm");
  if (followForm) {
    followForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("codingFollowup");
      const text = input.value.trim();
      if (!text) return;
      const btn = document.getElementById("codingFollowupBtn");
      input.disabled = true;
      if (btn) btn.disabled = true;
      try {
        await api(`/api/coding/sessions/${encodeURIComponent(sessionId)}/prompt`, {
          method: "POST",
          body: { text },
        });
        input.value = "";
        await fetchCodingDetail(sessionId, { silent: true });
        renderCodingSessionsList();
        bindCodingSessionListEvents();
        renderCodingSessionArea();
        scheduleCodingPoll();
        toast("Message sent", "ok");
      } catch (err) {
        toast(`Could not send follow-up: ${err.message}`, "error");
        input.disabled = false;
        if (btn) btn.disabled = false;
      }
    });
  }
}

function scheduleCodingPoll() {
  stopCodingPolling();
  if (state.view !== "coding") return;
  const oc = state.coding.detail?.opencode;
  if (!oc) return;
  if (!["running", "waiting_approval", "starting"].includes(oc.status)) return;
  state.coding.pollTimer = window.setTimeout(async () => {
    state.coding.pollTimer = null;
    if (state.view !== "coding" || !state.coding.activeSessionId) return;
    const prevStatus = state.coding.detail?.opencode?.status;
    try {
      await fetchCodingDetail(state.coding.activeSessionId, { silent: true });
      if (state.view === "coding") {
        renderCodingSessionsList();
        bindCodingSessionListEvents();
        renderCodingSessionArea();
      }
      if (state.coding.detail?.opencode?.status !== prevStatus) {
        await refreshInboxBadge();
      }
    } catch (err) {
      if (state.view === "coding") {
        renderCodingSessionArea();
      }
      if (state.coding.detail?.opencode?.status === prevStatus) {
        state.coding.detailError = err.message;
      }
    }
    scheduleCodingPoll();
  }, 1500);
}

// ---------------------------------------------------------------------------
// Dedicated Models and Integrations views
// ---------------------------------------------------------------------------

function integrationExecutionInfo(i) {
  const supported =
    i.executionSupported !== undefined ? i.executionSupported : i.kind === "opencode" || i.kind === "mcp";
  const status =
    i.executionStatus ||
    (supported ? (i.enabled ? "available" : "disabled") : "unavailable");
  const available =
    i.executionAvailable !== undefined ? i.executionAvailable : status === "available";
  const message =
    i.executionMessage ||
    (supported
      ? i.enabled
        ? "OpenCode runtime enabled; run Test to refresh readiness."
        : "Execution disabled: OpenCode coding and tool requests are blocked."
      : "Execution unavailable: no tool/runtime adapter is implemented for this kind; enable/disable only gates discovery/test checks.");
  return { supported, status, available, message };
}

function integrationExecutionChipHtml(i) {
  const info = integrationExecutionInfo(i);
  const cls =
    info.status === "available" ? "COMPLETED" : info.status === "disabled" ? "REVIEW" : "FAILED";
  const label =
    info.status === "available"
      ? "execution available"
      : info.status === "disabled"
        ? "execution disabled"
        : "execution unavailable";
  return `<span class="chip ${cls}" title="${esc(info.message)}">${label}</span>`;
}

function integrationExecutionLineHtml(i) {
  const info = integrationExecutionInfo(i);
  return `<span>execution: ${esc(info.status)}${info.message ? ` — ${esc(info.message)}` : ""}</span>`;
}

function integrationCategoryOf(i) {
  if (i.kind === "opencode") return "execution";
  if (i.kind === "mcp" || i.kind === "plugin" || i.kind === "local-executable") return "tools";
  return "other";
}

function integrationRegistryCardHtml(registry) {
  const allIntegrations = (registry && registry.integrations) || [];
  const filter = state.integrationFilter || "all";
  const q = (state.integrationSearch || "").trim().toLowerCase();
  const integrations = allIntegrations.filter((i) => {
    if (filter !== "all" && integrationCategoryOf(i) !== filter) return false;
    if (!q) return true;
    const hay = `${i.name} ${i.id} ${i.kind} ${i.transport} ${(i.capabilities || []).join(" ")}`.toLowerCase();
    return hay.includes(q);
  });
  const counts = {
    all: allIntegrations.length,
    tools: allIntegrations.filter((i) => integrationCategoryOf(i) === "tools").length,
    execution: allIntegrations.filter((i) => integrationCategoryOf(i) === "execution").length,
    other: allIntegrations.filter((i) => integrationCategoryOf(i) === "other").length,
  };
  return `
    <div class="card section">
      <div class="card-head">
        <h3 class="card-title">Unified integration registry</h3>
        <span class="pill">${allIntegrations.length} registered</span>
      </div>
      <div class="filter-tabs" role="tablist" aria-label="Integration categories">
        <button type="button" class="filter-tab ${filter === "all" ? "active" : ""}" data-int-filter="all">All (${counts.all})</button>
        <button type="button" class="filter-tab ${filter === "tools" ? "active" : ""}" data-int-filter="tools">Tools &amp; extensions (${counts.tools})</button>
        <button type="button" class="filter-tab ${filter === "execution" ? "active" : ""}" data-int-filter="execution">Execution adapters (${counts.execution})</button>
        <button type="button" class="filter-tab ${filter === "other" ? "active" : ""}" data-int-filter="other">APIs &amp; services (${counts.other})</button>
      </div>
      <div class="field" style="margin-bottom: 0.7rem">
        <label for="integrationSearch">Search integrations</label>
        <input id="integrationSearch" type="search" placeholder="Filter by name, kind, or capability…" value="${esc(state.integrationSearch || "")}" />
      </div>
      <div class="callout-warn">
        <strong>Discovery does not mean permission to execute.</strong> Testing an MCP server or integration may discover tools and capabilities, but tools only run when enabled and explicitly granted permission (<code>allow</code>). OpenCode is one optional execution adapter; other kinds remain <strong>unavailable for tool execution</strong> (discovery/test only).
      </div>
      <div class="stack">
        ${
          integrations.length === 0
            ? `<div class="empty-state"><strong>No matching integrations</strong>${allIntegrations.length ? "Try clearing the filter or search query." : "Add an MCP server, plugin, or adapter below."}</div>`
            : integrations
                .map((i) => {
                  const permEffect = i.permissions && i.permissions.effect ? i.permissions.effect : "none";
                  const purpose =
                    i.id === "opencode"
                      ? "Optional execution adapter for running coding tasks."
                      : i.kind === "mcp"
                        ? "MCP tool server (stdio/http) for structured workspace tools."
                        : `${i.kind} integration (discovery/test only unless adapter is supported).`;
                  return `
          <div class="list-item">
            <div class="row spread">
              <span class="item-title">${esc(i.name)} <span class="pill">${esc(i.kind === "opencode" ? "Execution adapter" : i.kind)}</span> <span class="pill">permission: ${esc(permEffect)}</span></span>
              <div class="row">
                <span class="chip ${i.enabled ? "COMPLETED" : "FAILED"}">${i.enabled ? "enabled" : "disabled"}</span>
                ${integrationExecutionChipHtml(i)}
                <button type="button" class="btn sm ${i.enabled ? "" : "ghost"}" data-toggle-integration="${esc(i.id)}" data-enabled="${i.enabled ? "1" : "0"}">${i.enabled ? "Disable" : "Enable"}</button>
                <button type="button" class="btn sm" data-test-integration="${esc(i.id)}">Test</button>
                ${i.id !== "opencode" ? `<button type="button" class="btn sm danger" data-delete-integration="${esc(i.id)}">Delete</button>` : ""}
              </div>
            </div>
            <div class="small muted">${esc(purpose)}</div>
            <details class="collapsible-card" style="margin-top: 0.35rem; padding: 0.45rem 0.65rem">
              <summary>Connection &amp; configuration details</summary>
              <span class="item-meta" style="margin-top: 0.4rem">
                <span class="mono">${esc(i.id)}</span>
                <span>transport: ${esc(i.transport)}</span>
                <span>endpoint: ${esc(i.endpoint || "—")}</span>
                <span>command: ${esc(i.command || "—")}</span>
                <span>auth: ${esc(i.authType)}${i.authEnv ? ` (${esc(i.authEnv)})` : ""}</span>
                <span>capabilities: ${esc((i.capabilities || []).join(", ") || "none")}</span>
                <span>installed: ${i.installed ? "yes" : "no"}</span>
                <span>configured: ${i.configured ? "yes" : "no"}</span>
                <span>last state: ${esc(i.lastState || "unchecked")}</span>
                ${integrationExecutionLineHtml(i)}
              </span>
              ${i.lastMessage ? `<span class="item-meta"><span>${esc(i.lastMessage)}</span><span>${i.lastCheckedAt ? esc(formatDate(i.lastCheckedAt)) : ""}</span></span>` : ""}
              ${i.kind === "mcp" ? `<span class="item-meta" style="margin-top: 0.35rem"><input data-call-tool="${esc(i.id)}" type="text" placeholder="tool name" size="14" /> <input data-call-args="${esc(i.id)}" type="text" placeholder='{"text":"hi"}' size="20" /> <button type="button" class="btn sm" data-call-integration="${esc(i.id)}">Call tool</button></span>` : ""}
            </details>
          </div>`;
                })
                .join("")
        }
      </div>
      <details class="collapsible-card">
        <summary>+ Add integration</summary>
        <form id="integrationForm" class="stack" style="margin-top: 0.7rem">
          <div class="form-grid">
            <div class="field"><label for="integrationName">Name</label><input id="integrationName" type="text" placeholder="e.g. My MCP server" /></div>
            <div class="field"><label for="integrationId">Id (optional)</label><input id="integrationId" type="text" placeholder="auto from name" /></div>
            <div class="field"><label for="integrationKind">Kind</label><select id="integrationKind"><option value="mcp">mcp</option><option value="plugin">plugin</option><option value="remote-api">remote-api</option><option value="local-executable">local-executable</option><option value="service">service</option><option value="custom">custom</option><option value="opencode">opencode</option></select></div>
            <div class="field"><label for="integrationTransport">Transport</label><input id="integrationTransport" type="text" value="http" /></div>
            <div class="field"><label for="integrationEndpoint">Endpoint URL (optional)</label><input id="integrationEndpoint" type="text" placeholder="http://127.0.0.1:..." /></div>
            <div class="field"><label for="integrationCommand">Command (MCP stdio / local executable)</label><input id="integrationCommand" type="text" placeholder="/path/to/executable" /></div>
            <div class="field"><label for="integrationAuthType">Auth type</label><input id="integrationAuthType" type="text" value="none" /></div>
            <div class="field"><label for="integrationAuthEnv">Auth env var (name only)</label><input id="integrationAuthEnv" type="text" placeholder="MY_API_KEY" /></div>
            <div class="field"><label for="integrationPermissions">Tool permission</label><select id="integrationPermissions"><option value="">none (no execution)</option><option value="allow">allow</option><option value="ask">ask</option><option value="deny">deny</option></select></div>
            <div class="field"><label for="integrationCapabilities">Capabilities</label><input id="integrationCapabilities" type="text" placeholder="tools, chat, coding" /></div>
            <div class="field"><label for="integrationProviderId">Linked providerId (optional)</label><input id="integrationProviderId" type="text" placeholder="provider registry id" /></div>
          </div>
          <div class="form-actions"><button type="submit" class="btn sm primary">Add integration</button></div>
        </form>
      </details>
    </div>`;
}

function discoveredHtmlFor(providerId) {
  const d = (state.discovered || {})[providerId];
  if (!d) return `<span class="hint">Not discovered yet — use “Discover models”.</span>`;
  if (d.error) return `<span class="hint">Discovery failed: ${esc(d.error)}</span>`;
  const q = (state.discoveredSearch || "").trim().toLowerCase();
  const visible = (d.models || []).filter((m) => !q || m.id.toLowerCase().includes(q));
  const rows = visible.length
    ? visible
        .map(
          (m) => `<div class="row spread">
            <span class="mono">${esc(m.id)}</span>
            <span class="row">
              <span class="chip COMPLETED">discovered</span>
              <span class="chip ${m.configured ? "COMPLETED" : ""}">configured: ${m.configured ? "yes" : "no"}</span>
              <span class="chip ${m.inferenceTested ? "COMPLETED" : ""}">inference-tested: ${m.inferenceTested ? "yes" : "no"}</span>
              ${m.configured ? "" : `<button type="button" class="btn sm primary" data-add-discovered data-provider="${esc(providerId)}" data-model="${esc(m.id)}">Add to registry</button>`}
            </span>
          </div>`,
        )
        .join("")
    : `<span class="hint">${q ? `No discovered models match “${esc(state.discoveredSearch)}”.` : "The endpoint listed no models."}</span>`;
  return `
    <span class="item-meta">
      <span class="status ${esc(d.status || "")}">${esc(statusLabel(d.status))}</span>
      <span>${esc(d.message || "")}</span>
      <span>discovered: ${(d.models || []).length} · checked ${esc(d.checkedAt ? formatDate(d.checkedAt) : "—")} · ${esc(d.latencyMs ?? "—")} ms</span>
      ${d.locationClass ? `<span>location: ${esc(d.locationClass)}</span>` : ""}
    </span>
    <div class="stack" style="margin-top: 0.4rem">${rows}</div>`;
}

function modelManagementHtml(registry) {
  const providers = (registry && registry.providers) || [];
  const models = (registry && registry.models) || [];
  const runtimes = (registry && registry.runtimes) || [];
  const statusFor = (id) => state.providerStatuses[id] || null;
  const modelCheckFor = (id) => (state.modelChecks || {})[id] || null;
  const providerOptions =
    providers.length === 0
      ? `<option value="">No providers</option>`
      : providers
          .map((p) => `<option value="${esc(p.id)}">${esc(p.label)} (${esc(p.id)})</option>`)
          .join("");
  const runtimeOptions = runtimes
    .map((r) => `<option value="${esc(r.id)}">${esc(r.name)} (${esc(r.kind)})</option>`)
    .join("");
  return `
    <div class="status-legend" aria-label="Model and provider status legend">
      <span class="status-legend-item"><span class="dot muted" aria-hidden="true"></span><strong>Listed</strong> saved profile</span>
      <span class="status-legend-item"><span class="dot checking" aria-hidden="true"></span><strong>Enabled</strong> allowed for selection</span>
      <span class="status-legend-item"><span class="dot ok" aria-hidden="true"></span><strong>Configured</strong> credentials / endpoint set</span>
      <span class="status-legend-item"><span class="dot ok" aria-hidden="true"></span><strong>Reachable</strong> connection check passed</span>
      <span class="status-legend-item"><span class="dot warn" aria-hidden="true"></span><strong>Discovered locally</strong> reported by local server</span>
    </div>

    <div class="card section">
      <div class="card-head">
        <h3 class="card-title">Provider registry (endpoints)</h3>
        <span class="pill">${providers.length} provider(s)</span>
      </div>
      <div class="notice info" style="margin-bottom: 0.7rem">
        <strong>How API keys work:</strong> ZenAgentic never stores secret keys in the browser or database. Put keys in your local <code>.env</code> file (e.g. <code>OPENAI_API_KEY</code>, <code>DEEPSEEK_API_KEY</code>, <code>CLAUDE_API_KEY</code> or <code>ANTHROPIC_API_KEY</code>) and restart the server. Custom providers below only take the <em>environment variable name</em>.
      </div>
      <p class="hint">Built-ins come from .env (toggle only); custom providers persist here. “Discover models” lists what the endpoint itself reports — nothing is guessed from names.</p>
      <div class="field" style="margin-bottom: 0.6rem"><label for="discoveredSearch">Search discovered models</label><input id="discoveredSearch" type="search" placeholder="Filter by model id…" value="${esc(state.discoveredSearch || "")}" /></div>
      <div class="stack">
        ${providers
          .map((p) => {
            const st = statusFor(p.id);
            return `
          <div class="list-item">
            <div class="row spread">
              <span class="item-title">${esc(p.label)} <span class="pill">${esc(p.kind)}</span> <span class="pill">${esc(p.category)}</span></span>
              <div class="row">
                <span class="chip ${p.enabled ? "COMPLETED" : "FAILED"}">${p.enabled ? "enabled" : "disabled"}</span>
                <button type="button" class="btn sm ${p.enabled ? "" : "ghost"}" data-toggle-provider="${esc(p.id)}" data-enabled="${p.enabled ? "1" : "0"}">${p.enabled ? "Disable" : "Enable"}</button>
                <button type="button" class="btn sm" data-check-provider="${esc(p.id)}">Check connection</button>
                <button type="button" class="btn sm" data-discover-provider="${esc(p.id)}">Discover models</button>
              </div>
            </div>
            <span class="item-meta">
              <span class="mono">${esc(p.id)}</span>
              <span class="mono">${esc(p.baseUrl)}</span>
              <span>default model: ${esc(p.model)}</span>
              <span>${p.isBuiltin ? "built-in (.env)" : "custom profile"}</span>
              <span>${p.available ? "configured credentials/local endpoint" : "missing API key"}</span>
              <span>${p.requiresApiKey ? `API key env: ${esc(p.apiKeyEnv || "not set")}` : "no API key required"}</span>
            </span>
            <span class="item-meta">
              <span>enabled: ${p.enabled ? "yes" : "no"}</span>
              <span>configured: ${p.available ? "yes" : "no"}</span>
              <span>connected: ${st === null || st === undefined ? "not checked" : st.connected ? "yes" : "no"}</span>
              <span>inference-ready: ${st === null || st === undefined ? "not tested" : st.inferenceReady ? "yes" : "no"}</span>
            </span>
            ${st ? `<span class="item-meta"><span class="status ${esc(st.status)}">${esc(statusLabel(st.status))}</span><span>${esc(st.message || "")}</span></span>` : ""}
            <div class="discovered-box" data-discovered-for="${esc(p.id)}">${discoveredHtmlFor(p.id)}</div>
          </div>`;
          })
          .join("")}
      </div>
      <details class="collapsible-card">
        <summary>+ Add provider</summary>
        <form id="providerForm" class="stack" style="margin-top: 0.7rem">
          <div class="form-grid">
            <div class="field"><label for="provLabel">Label</label><input id="provLabel" type="text" placeholder="e.g. Rented GPU Qwen" /></div>
            <div class="field"><label for="provId">Id (optional)</label><input id="provId" type="text" placeholder="auto from label" /></div>
            <div class="field"><label for="provKind">API type</label><select id="provKind"><option value="openai-compatible">OpenAI-compatible</option><option value="anthropic">Anthropic</option></select></div>
            <div class="field"><label for="provCategory">Category</label><select id="provCategory"><option value="cloud">Cloud / remote</option><option value="local">Local</option></select></div>
            <div class="field"><label for="provBaseUrl">Base URL</label><input id="provBaseUrl" type="url" placeholder="http://127.0.0.1:11434/v1" /></div>
            <div class="field"><label for="provModel">Default model id</label><input id="provModel" type="text" placeholder="qwen2.5:7b" /></div>
            <div class="field"><label for="provApiKeyEnv">API key env var (optional)</label><input id="provApiKeyEnv" type="text" placeholder="MY_GPU_API_KEY" /><span class="hint">Env variable name only — never paste the secret key here.</span></div>
            <div class="field"><label for="provRequiresKey">Requires API key</label><select id="provRequiresKey"><option value="0">No</option><option value="1">Yes</option></select></div>
            <div class="field"><label for="provRuntime">Runtime</label><select id="provRuntime"><option value="">None</option>${runtimeOptions}</select></div>
            <div class="field"><label for="provDescription">Description</label><input id="provDescription" type="text" placeholder="Optional" /></div>
          </div>
          <div class="form-actions"><button type="submit" class="btn sm primary">Add provider</button></div>
        </form>
      </details>
    </div>

    <div class="card section">
      <div class="card-head">
        <h3 class="card-title">Model registry (profiles)</h3>
        <span class="pill">${models.length} model(s)</span>
      </div>
      <p class="hint">Enable/Disable controls whether this profile can be selected in ZenAgentic — it does not prove credentials are set or a local model is present. "Check connection" only lists the provider's models — no inference, no cost.</p>
      <div class="model-profile-list">
        ${
          models.length === 0
            ? `<div class="empty-state"><strong>No model profiles yet</strong>Add a model below.</div>`
            : models
                .map((m) => {
                  const obs = m.observations || {};
                  const check = modelCheckFor(m.id);
                  const prov = providers.find((p) => p.id === m.providerId) || m.provider || null;
                  const provCheck = check || statusFor(m.providerId);
                  const isLocal = prov?.category === "local";
                  const providerConfigText = !prov
                    ? "provider: unknown"
                    : prov.requiresApiKey
                      ? prov.hasApiKey
                        ? `provider: credentials configured (${prov.apiKeyEnv || "env"})`
                        : `provider: missing ${prov.apiKeyEnv || "API key"}`
                      : "provider: local endpoint (no key required)";
                  const reachableText = !provCheck
                    ? "reachable: not checked"
                    : provCheck.connected
                      ? "reachable: yes"
                      : provCheck.status === "unconfigured"
                        ? "reachable: not checked (unconfigured)"
                        : `reachable: no (${statusLabel(provCheck.status)})`;
                  let localModelText = "";
                  if (isLocal) {
                    const disc = (state.discovered || {})[m.providerId];
                    const reportedInDisc =
                      disc && Array.isArray(disc.models) && disc.models.some((dm) => dm.id === m.modelId);
                    const checkedDisc =
                      disc && Array.isArray(disc.models) && !disc.error && disc.status !== "disconnected";
                    if ((check && check.modelAvailable === true) || reportedInDisc) {
                      localModelText = "local server: model reported";
                    } else if ((check && check.modelAvailable === false) || checkedDisc) {
                      localModelText = "local server: model not reported";
                    } else {
                      localModelText = "local server: not checked (preset profile)";
                    }
                  }
                  return `
            <div class="model-profile-row">
              <div class="model-profile-col">
                <span class="item-title">${esc(m.label)}</span>
                <span class="small muted mono">${esc(m.providerId)}/${esc(m.modelId)}</span>
              </div>
              <div class="model-profile-col">
                <span class="small">${esc(providerConfigText)}</span>
                <span class="small muted">${esc(reachableText)}</span>
              </div>
              <div class="model-profile-col">
                <span class="small">${localModelText ? esc(localModelText) : esc(prov?.category === "cloud" ? "cloud API (remote after connection)" : "availability not checked")}</span>
                <span class="small muted">inference-ready: ${m.verifiedCapabilities && m.verifiedCapabilities.chat ? "verified" : "not tested"}</span>
              </div>
              <div class="model-profile-actions">
                <span class="chip ${m.enabled ? "COMPLETED" : "FAILED"}">${m.enabled ? "profile: enabled" : "profile: disabled"}</span>
                <button type="button" class="btn sm ${m.enabled ? "" : "ghost"}" data-toggle-model="${esc(m.id)}" data-enabled="${m.enabled ? "1" : "0"}">${m.enabled ? "Disable" : "Enable"}</button>
                <button type="button" class="btn sm" data-check-model="${esc(m.id)}">Check connection</button>
                <button type="button" class="btn sm danger" data-delete-model="${esc(m.id)}">Delete</button>
              </div>
              <div class="model-profile-extra">
                <span class="pill">${esc(prov?.category || "unknown")}</span>
                <span class="pill">${m.runtime ? esc(m.runtime.kind + ": " + m.runtime.name) : "no runtime"}</span>
                ${(m.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}
                <span>context: ${m.contextLimit === null ? "unknown" : formatTokens(m.contextLimit)}</span>
                <span>tools: ${m.supportsTools === null ? "unknown" : m.supportsTools ? "yes" : "no"}</span>
                <span>image: ${m.supportsImageInput === null || m.supportsImageInput === undefined ? "unknown" : m.supportsImageInput ? "yes" : "no"}</span>
                ${capabilitySpanHtml("declared", m.capabilities)}
                <span>price: ${m.price ? `${esc(m.price.currency)} ${m.price.inputPer1M}/${m.price.outputPer1M} per 1M` : "unknown"}</span>
                <span>requests: ${formatTokens(obs.requests || 0)}</span>
                ${check ? `<span class="status ${esc(check.status)}">${esc(statusLabel(check.status))}</span><span>${esc(check.message || "")}</span>` : ""}
              </div>
            </div>`;
                })
                .join("")
        }
      </div>
      <details class="collapsible-card">
        <summary>+ Add model profile</summary>
        <form id="modelForm" class="stack" style="margin-top: 0.7rem">
          <div class="form-grid">
            <div class="field"><label for="modelProvider">Provider</label><select id="modelProvider">${providerOptions}</select></div>
            <div class="field"><label for="modelModelId">Model id</label><input id="modelModelId" type="text" placeholder="e.g. qwen2.5-7b" /></div>
            <div class="field"><label for="modelLabel">Label</label><input id="modelLabel" type="text" placeholder="Optional" /></div>
            <div class="field"><label for="modelTags">Tags</label><input id="modelTags" type="text" placeholder="open-weight, abliterated" /></div>
            <div class="field"><label for="modelContextLimit">Context limit</label><input id="modelContextLimit" type="number" min="1" step="1" placeholder="unknown" /></div>
            <div class="field"><label for="modelOutputLimit">Output limit</label><input id="modelOutputLimit" type="number" min="1" step="1" placeholder="unknown" /></div>
            <div class="field"><label for="modelSupportsTools">Tool calling</label><select id="modelSupportsTools"><option value="">unknown</option><option value="1">supported</option><option value="0">not supported</option></select></div>
            <div class="field"><label for="modelSupportsStructured">Structured output</label><select id="modelSupportsStructured"><option value="">unknown</option><option value="1">supported</option><option value="0">not supported</option></select></div>
            <div class="field"><label for="modelSupportsImage">Image input</label><select id="modelSupportsImage"><option value="">unknown</option><option value="1">supported</option><option value="0">not supported</option></select></div>
            <div class="field"><label for="modelInputPrice">Input $/1M</label><input id="modelInputPrice" type="number" min="0" step="0.0001" placeholder="unknown" /></div>
            <div class="field"><label for="modelOutputPrice">Output $/1M</label><input id="modelOutputPrice" type="number" min="0" step="0.0001" placeholder="unknown" /></div>
            <div class="field"><label for="modelRuntime">Runtime</label><select id="modelRuntime"><option value="">None</option>${runtimeOptions}</select></div>
          </div>
          <div class="form-actions"><button type="submit" class="btn sm primary">Add model</button></div>
        </form>
      </details>
    </div>

    <div class="card section">
      <div class="card-head">
        <h3 class="card-title">Execution runtimes</h3>
        <span class="pill">${runtimes.length} runtime(s)</span>
      </div>
      <div class="stack">
        ${runtimes
          .map(
            (r) => `
          <div class="list-item">
            <div class="row spread"><span class="item-title">${esc(r.name)}</span><span class="pill">${esc(r.kind)}</span></div>
            <span class="item-meta"><span class="chip ${r.enabled ? "COMPLETED" : "FAILED"}">${r.enabled ? "enabled" : "disabled"}</span><span class="mono">${esc(r.address || "address not set")}</span></span>
            <span class="item-meta"><span>${esc(r.notes || "")}</span></span>
          </div>`,
          )
          .join("")}
      </div>
      <details class="collapsible-card">
        <summary>+ Add runtime</summary>
        <form id="runtimeForm" class="stack" style="margin-top: 0.7rem">
          <div class="form-grid">
            <div class="field"><label for="runtimeName">Name</label><input id="runtimeName" type="text" placeholder="e.g. Rented GPU" /></div>
            <div class="field"><label for="runtimeKind">Kind</label><select id="runtimeKind"><option value="self-hosted-gpu">self-hosted-gpu</option><option value="local">local</option><option value="lan">lan</option><option value="cloud-api">cloud-api</option><option value="opencode">opencode</option></select></div>
            <div class="field"><label for="runtimeAddress">Address</label><input id="runtimeAddress" type="text" placeholder="Optional URL/host" /></div>
          </div>
          <div class="form-actions"><button type="submit" class="btn sm primary">Add runtime</button></div>
        </form>
      </details>
    </div>`;
}

function renderModelsView() {
  const registry = state.registry || {};
  viewRoot.innerHTML = `
    ${modelManagementHtml(registry)}
    <details class="collapsible-card section">
      <summary>Optional: OpenCode live model discovery</summary>
      <p class="hint" style="margin-top: 0.5rem">Lists chat models your running OpenCode adapter reports for a workspace. Selection happens in Coding Agent; nothing here is downloaded or inferred.</p>
      <div class="form-grid">
        <div class="field"><label for="ocDirectory">Workspace directory</label><input id="ocDirectory" type="text" placeholder="e.g. /path/to/workspace" /></div>
      </div>
      <div class="form-actions"><button type="button" class="btn sm primary" id="ocDiscoverBtn">Discover OpenCode models</button></div>
      <div id="ocDiscoveredResults" style="margin-top: 0.6rem"><span class="hint">Not discovered yet.</span></div>
    </details>
    <div class="card section">
      <div class="card-head"><h3 class="card-title">Related controls</h3></div>
      <p class="hint">Task routing policies, execution &amp; spending limits, verification policies, and backups live in <strong>Settings</strong>. Optional adapters and MCP servers live in <strong>Integrations</strong>.</p>
      <div class="form-actions">
        <button type="button" class="btn sm" data-goto="settings">Open Settings</button>
        <button type="button" class="btn sm" data-goto="integrations">Open Integrations</button>
        <button type="button" class="btn sm" data-goto="coding">Open Coding Agent</button>
      </div>
    </div>`;
  bindRegistryEvents();
  viewRoot.querySelectorAll("[data-goto]").forEach((el) => {
    el.addEventListener("click", () => navigate(el.getAttribute("data-goto")));
  });
  const ocBtn = document.getElementById("ocDiscoverBtn");
  const ocOut = document.getElementById("ocDiscoveredResults");
  if (ocBtn && ocOut) {
    ocBtn.addEventListener("click", async () => {
      try {
        let directory = document.getElementById("ocDirectory").value.trim();
        if (!directory) {
          const ws = await api("/api/coding/workspaces");
          directory = ws.defaultDirectory || ws.workspaces?.[0]?.directory || "";
          if (directory) document.getElementById("ocDirectory").value = directory;
        }
        if (!directory) throw new Error("Enter a workspace directory (or open Coding Agent once to populate workspaces)");
        const data = await api(`/api/opencode/models?directory=${encodeURIComponent(directory)}`);
        state.opencodeDiscovered = data;
        const rows = (data.models || [])
          .map(
            (m) => `<div class="row spread"><span><span class="mono">${esc(m.providerID)}/${esc(m.id)}</span> <span class="muted">${esc(m.name)}</span></span><span class="row">${m.free ? '<span class="chip COMPLETED">free</span>' : ""}<span class="hint">select in Coding Agent</span></span></div>`,
          )
          .join("");
        ocOut.innerHTML = data.models?.length
          ? `<div class="stack">${rows}</div>`
          : `<span class="hint">OpenCode listed no chat models for ${esc(data.directory)}.</span>`;
      } catch (err) {
        ocOut.innerHTML = `<span class="notice">${esc(err.message)}</span>`;
      }
    });
  }
}

function renderIntegrationsView() {
  const registry = state.registry || {};
  viewRoot.innerHTML = `
    ${integrationRegistryCardHtml(registry)}
    <details class="advanced section">
      <summary>System relationship map (diagnostics)</summary>
      ${relationshipGraphCardHtml()}
    </details>
  `;
  viewRoot.querySelectorAll("[data-int-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.integrationFilter = btn.getAttribute("data-int-filter") || "all";
      renderIntegrationsView();
    });
  });
  const searchEl = document.getElementById("integrationSearch");
  if (searchEl) {
    searchEl.addEventListener("input", () => {
      state.integrationSearch = searchEl.value;
      const pos = searchEl.selectionStart ?? searchEl.value.length;
      renderIntegrationsView();
      const restored = document.getElementById("integrationSearch");
      if (restored) {
        restored.focus();
        try {
          restored.setSelectionRange(pos, pos);
        } catch {
          /* ignore */
        }
      }
    });
  }
  bindRegistryEvents();
  renderRelationshipGraph();
}

// ---------------------------------------------------------------------------
// Calendar view (real task activity; external calendar integrations planned)
// ---------------------------------------------------------------------------

function renderCalendarView() {
  const tasks = state.tasks || [];
  const integrations = state.calendarIntegrations || [];
  const projectName = (id) => (state.projects || []).find((p) => p.id === id)?.name || "";
  const events = [];
  for (const t of tasks) {
    if (t.createdAt) {
      events.push({ time: t.createdAt, date: t.createdAt.slice(0, 10), label: "created", task: t });
    }
    if (t.completedAt) {
      events.push({
        time: t.completedAt,
        date: t.completedAt.slice(0, 10),
        label: t.status === "COMPLETED" ? "completed" : "ended",
        task: t,
      });
    }
    if (t.updatedAt && t.updatedAt !== t.createdAt) {
      events.push({ time: t.updatedAt, date: t.updatedAt.slice(0, 10), label: "updated", task: t });
    }
  }
  events.sort((a, b) => String(b.time).localeCompare(String(a.time)));
  const groups = new Map();
  for (const e of events) {
    if (!groups.has(e.date)) groups.set(e.date, []);
    groups.get(e.date).push(e);
  }
  viewRoot.innerHTML = `
    <div class="notice info section">
      <strong>Task activity calendar.</strong> External calendar integrations are not configured yet${integrations.length ? "" : " (0 configured)"}. This view shows real persisted task dates from ZenAgentic's database.
    </div>
    ${
      events.length === 0
        ? `<div class="card"><div class="empty-state"><strong>No task activity yet</strong>Create and run tasks in Projects; their created, updated and completed dates will appear here.</div></div>`
        : [...groups.entries()]
            .map(
              ([date, list]) => `
        <div class="card section">
          <div class="card-head"><h3 class="card-title">${esc(date)}</h3><span class="pill">${list.length} event(s)</span></div>
          <div class="stack">
            ${list
              .map(
                (e) => `
              <div class="list-item">
                <div class="row spread">
                  <span class="item-title">${esc(e.task.title)}</span>
                  <span class="row"><span class="chip ${esc(e.label === "completed" ? "COMPLETED" : e.label === "ended" ? "FAILED" : "PENDING")}">${esc(e.label)}</span><span class="chip ${esc(e.task.status)}">${esc(e.task.status)}</span></span>
                </div>
                <span class="item-meta">
                  <span>${esc(new Date(e.time).toLocaleTimeString())}</span>
                  <span>Agent: ${esc(e.task.agentName || "unassigned")}</span>
                  <span>Project: ${esc(e.task.projectName || projectName(e.task.projectId) || "none")}</span>
                  ${e.task.parentTaskId ? `<span>Parent task: ${esc(e.task.parentTaskId.slice(0, 8))}</span>` : ""}
                </span>
              </div>`,
              )
              .join("")}
          </div>
        </div>`,
            )
            .join("")
    }`;
}

// ---------------------------------------------------------------------------
// Interactive relationship graph (lightweight SVG, real persisted data)
// ---------------------------------------------------------------------------

const GRAPH_CATEGORY_ORDER = [
  "agent",
  "model",
  "provider",
  "runtime",
  "tool",
  "project",
  "task",
  "memory",
  "integration",
  "worker",
  "remote_task",
  "verification_policy",
];
const GRAPH_CATEGORY_LABELS = {
  agent: "Agents",
  model: "Models",
  provider: "Providers",
  runtime: "Runtimes",
  tool: "Tools",
  project: "Projects",
  task: "Tasks",
  memory: "Memory",
  integration: "Integrations",
  worker: "Workers",
  remote_task: "Remote tasks",
  verification_policy: "Verification policies",
};
const GRAPH_CATEGORY_VIEWS = {
  agent: "agents",
  model: "models",
  provider: "models",
  runtime: "models",
  tool: "settings",
  project: "projects",
  task: "projects",
  memory: "memory",
  integration: "integrations",
  worker: "devices",
  remote_task: "devices",
  verification_policy: "settings",
};

function graphNodesFromState() {
  const nodes = state.relationships?.nodes || {};
  const out = [];
  const add = (category, list, labelFn) => {
    for (const item of list || []) {
      if (!item || item.id === undefined || item.id === null) continue;
      out.push({
        key: `${category}:${item.id}`,
        category,
        id: String(item.id),
        label: String(labelFn(item)),
        raw: item,
      });
    }
  };
  add("agent", nodes.agents, (x) => x.name || x.id);
  add("model", nodes.models, (x) => x.label || x.id);
  add("provider", nodes.providers, (x) => x.label || x.id);
  add("runtime", nodes.runtimes, (x) => x.name || x.id);
  add("tool", nodes.tools, (x) => x.name || x.id);
  add("project", nodes.projects, (x) => x.name || x.id);
  add("task", nodes.tasks, (x) => `${String(x.title || x.id).slice(0, 30)} [${x.status || ""}]`);
  add("memory", nodes.memories, (x) => x.title || x.id);
  add("integration", nodes.integrations, (x) => x.name || x.id);
  add("worker", nodes.workers, (x) => x.name || x.id);
  add("remote_task", nodes.remoteTasks, (x) => `${x.kind || "remote task"} [${x.status || ""}]`);
  add("verification_policy", nodes.verificationPolicies, (x) => x.name || x.id);
  return out;
}

function relationshipGraphCardHtml() {
  const filter = state.graphFilter || "all";
  return `
    <div class="card section" id="relationshipGraphCard">
      <div class="card-head">
        <h3 class="card-title">Relationship map (real stored configuration)</h3>
        <div class="row">
          <label class="small" for="graphFilter">Focus</label>
          <select id="graphFilter">
            <option value="all" ${filter === "all" ? "selected" : ""}>All types</option>
            ${GRAPH_CATEGORY_ORDER.map(
              (cat) =>
                `<option value="${cat}" ${filter === cat ? "selected" : ""}>${esc(GRAPH_CATEGORY_LABELS[cat] || cat)}</option>`,
            ).join("")}
          </select>
        </div>
      </div>
      <p class="hint">Click a node to inspect its real stored connections and open the relevant configuration screen. Lightweight SVG, no external graph library.</p>
      <div id="relationshipGraph" class="graph-wrap"></div>
    </div>`;
}

function renderRelationshipGraph() {
  const container = document.getElementById("relationshipGraph");
  const filterEl = document.getElementById("graphFilter");
  if (filterEl) {
    filterEl.onchange = () => {
      state.graphFilter = filterEl.value;
      renderRelationshipGraph();
    };
  }
  if (!container) return;
  const allNodes = graphNodesFromState();
  const allLinks = (state.relationships?.links || []).filter(
    (l) => typeof l.from === "string" && typeof l.to === "string",
  );
  if (allNodes.length === 0) {
    container.innerHTML = `<div class="empty-state"><strong>No relationships yet</strong>Create agents, models, projects, tasks or integrations to populate the map.</div>`;
    return;
  }
  const nodeByKey = new Map(allNodes.map((n) => [n.key, n]));
  const filter = state.graphFilter || "all";
  let allowedKeys = null;
  if (filter !== "all") {
    allowedKeys = new Set(allNodes.filter((n) => n.category === filter).map((n) => n.key));
    for (const l of allLinks) {
      if (allowedKeys.has(l.from) && nodeByKey.has(l.to)) allowedKeys.add(l.to);
      if (allowedKeys.has(l.to) && nodeByKey.has(l.from)) allowedKeys.add(l.from);
    }
  }
  const limitPerCategory = filter === "all" ? 6 : 16;
  const visibleByCategory = new Map();
  for (const n of allNodes) {
    if (allowedKeys && !allowedKeys.has(n.key)) continue;
    if (!visibleByCategory.has(n.category)) visibleByCategory.set(n.category, []);
    visibleByCategory.get(n.category).push(n);
  }
  const shownByCategory = new Map();
  const shownNodes = [];
  for (const cat of GRAPH_CATEGORY_ORDER) {
    const list = visibleByCategory.get(cat) || [];
    if (list.length === 0) continue;
    const shown = list.slice(0, limitPerCategory);
    shownByCategory.set(cat, shown);
    shownNodes.push(...shown);
  }
  const shownKeys = new Set(shownNodes.map((n) => n.key));
  const shownLinks = allLinks.filter((l) => shownKeys.has(l.from) && shownKeys.has(l.to));
  const columns = GRAPH_CATEGORY_ORDER.filter((cat) => (shownByCategory.get(cat) || []).length > 0);
  const colW = 132;
  const rowH = 34;
  const padX = 16;
  const padY = 46;
  const maxCount = Math.max(1, ...columns.map((cat) => shownByCategory.get(cat).length));
  const width = Math.max(680, padX * 2 + columns.length * colW);
  const height = Math.max(220, padY + maxCount * rowH + 28);
  const positions = new Map();
  columns.forEach((cat, ci) => {
    const list = shownByCategory.get(cat) || [];
    list.forEach((n, ni) => {
      positions.set(n.key, { x: padX + ci * colW, y: padY + ni * rowH, node: n });
    });
  });
  const selected = state.graphSelected && positions.has(state.graphSelected) ? state.graphSelected : null;
  const edgeSvg = shownLinks
    .map((l) => {
      const a = positions.get(l.from);
      const b = positions.get(l.to);
      if (!a || !b) return "";
      const highlight = selected && (l.from === selected || l.to === selected);
      return `<line class="graph-edge${highlight ? " highlight" : ""}" x1="${a.x + 58}" y1="${a.y + 12}" x2="${b.x + 58}" y2="${b.y + 12}"><title>${esc(l.type)}: ${esc(nodeByKey.get(l.from)?.label || l.from)} → ${esc(nodeByKey.get(l.to)?.label || l.to)}</title></line>`;
    })
    .join("");
  const nodeSvg = shownNodes
    .map((n) => {
      const pos = positions.get(n.key);
      const short = n.label.length > 16 ? `${n.label.slice(0, 15)}…` : n.label;
      const isSelected = selected === n.key;
      return `<g class="graph-node graph-${esc(n.category)}${isSelected ? " selected" : ""}" data-graph-node="${esc(n.key)}" tabindex="0" role="button" aria-label="${esc(n.category)}: ${esc(n.label)}">
        <rect x="${pos.x}" y="${pos.y}" width="116" height="24" rx="7"></rect>
        <text x="${pos.x + 6}" y="${pos.y + 16}">${esc(short)}</text>
        <title>${esc(n.category)}: ${esc(n.label)}</title>
      </g>`;
    })
    .join("");
  const headers = columns
    .map((cat, ci) => {
      const count = (visibleByCategory.get(cat) || []).length;
      const shownCount = (shownByCategory.get(cat) || []).length;
      const label = `${GRAPH_CATEGORY_LABELS[cat] || cat} (${shownCount}${count > shownCount ? "/" + count : ""})`;
      return `<text class="graph-col-label" x="${padX + ci * colW + 6}" y="24">${esc(label)}</text>`;
    })
    .join("");
  let details = "";
  if (selected) {
    const node = nodeByKey.get(selected);
    const connections = allLinks.filter((l) => l.from === selected || l.to === selected);
    details = `
      <div class="graph-details">
        <div class="row spread">
          <strong>${esc(node?.category)}: ${esc(node?.label)}</strong>
          <button type="button" class="btn sm primary" data-graph-open="${esc(node?.category || "")}">Open ${esc(GRAPH_CATEGORY_LABELS[node?.category] || node?.category || "view")}</button>
        </div>
        <div class="small muted mono">${esc(selected)}</div>
        ${
          connections.length === 0
            ? `<div class="empty-state" style="margin-top:0.4rem">No stored relationships for this node.</div>`
            : `<div class="stack" style="margin-top:0.4rem">${connections
                .map((l) => {
                  const other = l.from === selected ? nodeByKey.get(l.to) : nodeByKey.get(l.from);
                  const dir = l.from === selected ? "→" : "←";
                  return `<div class="list-item"><span class="small">${esc(l.type)} ${dir} ${esc(other?.category || "unknown")}: ${esc(other?.label || (l.from === selected ? l.to : l.from))}${l.effect ? ` [effect: ${esc(l.effect)}]` : ""}${l.visibility ? ` [${esc(l.visibility)}]` : ""}${l.status ? ` [${esc(l.status)}]` : ""}</span></div>`;
                })
                .join("")}</div>`
        }
      </div>`;
  }
  container.innerHTML = `
    <svg class="relationship-svg" viewBox="0 0 ${width} ${height}" style="width:100%;min-width:${Math.min(width, 680)}px;height:auto" role="img" aria-label="Relationship map of stored ZenAgentic configuration">
      ${headers}
      ${edgeSvg}
      ${nodeSvg}
    </svg>
    <div class="item-meta" style="margin-top:0.35rem">
      <span>Showing ${shownNodes.length} of ${allNodes.length} node(s)${allowedKeys ? " (focused)" : " (max 6 per type; use Focus to inspect)"} · ${shownLinks.length} link(s)</span>
    </div>
    ${details}`;
  container.querySelectorAll("[data-graph-node]").forEach((el) => {
    const select = () => {
      const key = el.getAttribute("data-graph-node");
      state.graphSelected = state.graphSelected === key ? null : key;
      renderRelationshipGraph();
    };
    el.addEventListener("click", select);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        select();
      }
    });
  });
  container.querySelectorAll("[data-graph-open]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const category = btn.getAttribute("data-graph-open");
      const view = GRAPH_CATEGORY_VIEWS[category];
      if ((category === "tool" || category === "verification_policy") && view === "settings") {
        state.settingsAdvancedOpen = true;
      }
      if (view) void navigate(view);
    });
  });
}

// ---------------------------------------------------------------------------
// Global events + init
// ---------------------------------------------------------------------------

function bindGlobalEvents() {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      void navigate(btn.getAttribute("data-view"));
    });
  });
  menuBtn.addEventListener("click", openSidebar);
  overlay.addEventListener("click", closeSidebar);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeSidebar();
  });
  window.addEventListener("popstate", onHashNavigation);
  window.addEventListener("hashchange", onHashNavigation);
}

bindGlobalEvents();
void navigate(viewFromHash() || "dashboard", { push: false });
