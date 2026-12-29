const messagesEl = document.getElementById("messages");
const emptyEl = document.getElementById("empty");
const providerEl = document.getElementById("provider");
const statusBadgeEl = document.getElementById("statusBadge");
const testBtnEl = document.getElementById("testBtn");
const formEl = document.getElementById("composer");
const inputEl = document.getElementById("input");
const sendEl = document.getElementById("send");
const clearEl = document.getElementById("clear");
const connTitleEl = document.getElementById("connTitle");
const connDescriptionEl = document.getElementById("connDescription");
const connUrlEl = document.getElementById("connUrl");
const connModelEl = document.getElementById("connModel");
const connKeyEl = document.getElementById("connKey");
const connMessageEl = document.getElementById("connMessage");

const STATUS_LABELS = {
  connected: "Connected",
  disconnected: "Disconnected",
  error: "Error",
  unconfigured: "Not configured",
  checking: "Checking…",
};

/** Conversation history sent to the backend (role/content only). */
const history = [];
let providers = [];
let busy = false;
let checkToken = 0;

function setBusy(value) {
  busy = value;
  sendEl.disabled = value;
  inputEl.disabled = value;
  providerEl.disabled = value;
}

function selectedProvider() {
  return providers.find((p) => p.id === providerEl.value) ?? null;
}

function renderStatus(status, message) {
  const label = STATUS_LABELS[status] ?? status;
  statusBadgeEl.textContent = label;
  statusBadgeEl.className = `status ${status}`;
  connMessageEl.textContent = message || "";
  connMessageEl.className = `conn-message ${status}`;
}

function renderProviderInfo(provider) {
  if (!provider) return;
  connTitleEl.textContent = provider.label;
  connDescriptionEl.textContent = provider.description || "";
  connUrlEl.textContent = provider.baseUrl;
  connModelEl.textContent = provider.model;
  if (!provider.requiresApiKey) {
    connKeyEl.textContent = "Not needed for this local provider";
  } else if (provider.hasApiKey) {
    connKeyEl.textContent = `API key provided (${provider.apiKeyEnv})`;
  } else {
    connKeyEl.textContent = `Missing — add ${provider.apiKeyEnv} to .env`;
  }
}

async function testConnection(providerId) {
  const provider = providers.find((p) => p.id === providerId);
  if (!provider) return;
  const token = ++checkToken;
  testBtnEl.disabled = true;
  statusBadgeEl.textContent = STATUS_LABELS.checking;
  statusBadgeEl.className = "status checking";
  connMessageEl.textContent = "Testing connection…";
  connMessageEl.className = "conn-message checking";
  try {
    const res = await fetch(`/api/providers/${encodeURIComponent(providerId)}/test`, {
      method: "POST",
    });
    const data = await res.json().catch(() => ({}));
    if (token !== checkToken) return; // A newer check superseded this one.
    if (!res.ok) {
      renderStatus("error", data.error || `Could not test connection (HTTP ${res.status})`);
      return;
    }
    renderStatus(data.status, data.message);
  } catch (err) {
    if (token !== checkToken) return;
    renderStatus("error", `Could not reach the ZenAgentic server: ${err.message}`);
  } finally {
    if (token === checkToken) testBtnEl.disabled = false;
  }
}

function addMessage(role, content, meta) {
  if (emptyEl) emptyEl.style.display = "none";
  const el = document.createElement("div");
  el.className = `msg ${role}`;
  if (meta) {
    const metaEl = document.createElement("span");
    metaEl.className = "meta";
    metaEl.textContent = meta;
    el.appendChild(metaEl);
  }
  const body = document.createElement("span");
  body.textContent = content;
  el.appendChild(body);
  messagesEl.appendChild(el);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return el;
}

async function loadProviders() {
  try {
    const res = await fetch("/api/providers");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    providers = data.providers || [];
    providerEl.innerHTML = "";
    for (const p of providers) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = `${p.label} — ${p.model}`;
      if (p.id === data.defaultProvider) opt.selected = true;
      providerEl.appendChild(opt);
    }
    if (!selectedProvider() && providers.length > 0) {
      providerEl.value = providers[0].id;
    }
    const selected = selectedProvider();
    renderProviderInfo(selected);
    if (selected) void testConnection(selected.id);
  } catch (err) {
    renderStatus("error", `Could not load providers: ${err.message}`);
  }
}

async function sendMessage() {
  const text = inputEl.value.trim();
  if (!text || busy) return;
  inputEl.value = "";
  addMessage("user", text);
  history.push({ role: "user", content: text });
  setBusy(true);

  const pending = addMessage("assistant", "…", "thinking");
  const body = pending.querySelector("span:last-child");

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: providerEl.value, messages: history }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    body.textContent = data.reply;
    pending.querySelector(".meta").textContent = `${data.provider} · ${data.model}`;
    history.push({ role: "assistant", content: data.reply });
    renderStatus("connected", "Connected. The last message was answered successfully.");
  } catch (err) {
    pending.remove();
    addMessage("error", `Error: ${err.message}`);
    // Keep history consistent: remove the failed user turn so retry works cleanly.
    history.pop();
    void testConnection(providerEl.value);
  } finally {
    setBusy(false);
    inputEl.focus();
  }
}

providerEl.addEventListener("change", () => {
  const provider = selectedProvider();
  renderProviderInfo(provider);
  if (provider) void testConnection(provider.id);
});

testBtnEl.addEventListener("click", () => {
  void testConnection(providerEl.value);
});

formEl.addEventListener("submit", (e) => {
  e.preventDefault();
  void sendMessage();
});

inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    void sendMessage();
  }
});

clearEl.addEventListener("click", () => {
  if (busy) return;
  history.length = 0;
  messagesEl.querySelectorAll(".msg").forEach((el) => el.remove());
  if (emptyEl) emptyEl.style.display = "";
  inputEl.focus();
});

void loadProviders();
inputEl.focus();
