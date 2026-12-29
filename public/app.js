const messagesEl = document.getElementById("messages");
const emptyEl = document.getElementById("empty");
const providerEl = document.getElementById("provider");
const statusBadgeEl = document.getElementById("statusBadge");
const testBtnEl = document.getElementById("testBtn");
const inferBtnEl = document.getElementById("inferBtn");
const formEl = document.getElementById("composer");
const inputEl = document.getElementById("input");
const sendEl = document.getElementById("send");
const newChatEl = document.getElementById("newChat");
const deleteChatEl = document.getElementById("deleteChat");
const conversationEl = document.getElementById("conversation");
const connTitleEl = document.getElementById("connTitle");
const connDescriptionEl = document.getElementById("connDescription");
const connUrlEl = document.getElementById("connUrl");
const connModelEl = document.getElementById("connModel");
const connKeyEl = document.getElementById("connKey");
const connMessageEl = document.getElementById("connMessage");
const checkConnectedEl = document.getElementById("checkConnected");
const checkAuthEl = document.getElementById("checkAuth");
const checkModelEl = document.getElementById("checkModel");
const checkInferenceEl = document.getElementById("checkInference");

const STATUS_LABELS = {
  connected: "Connected",
  authenticated: "Authenticated",
  "inference-ready": "Inference ready",
  disconnected: "Disconnected",
  error: "Error",
  unconfigured: "Not configured",
  checking: "Checking…",
};

/** Conversation history sent to the backend (role/content only). */
const history = [];
let providers = [];
let activeConversationId = null;
let busy = false;
let testing = false;
let checkToken = 0;

function setBusy(value) {
  busy = value;
  sendEl.disabled = value;
  inputEl.disabled = value;
  providerEl.disabled = value;
  newChatEl.disabled = value;
  testBtnEl.disabled = value || testing;
  inferBtnEl.disabled = value || testing;
  deleteChatEl.disabled = value || activeConversationId === null;
}

function selectedProvider() {
  return providers.find((p) => p.id === providerEl.value) ?? null;
}

function setCheck(el, label, state, text) {
  el.className = state || "";
  el.textContent = `${label}: ${text}`;
}

function renderChecks(status, provider) {
  if (!status) {
    setCheck(checkConnectedEl, "Network", "", "not checked");
    setCheck(checkAuthEl, "Credentials", "", "not checked");
    setCheck(checkModelEl, "Model available", "", "not checked");
    setCheck(checkInferenceEl, "Inference", "", "not tested");
    return;
  }
  setCheck(
    checkConnectedEl,
    "Network",
    status.connected ? "yes" : status.status === "disconnected" ? "no" : "",
    status.connected ? "reachable" : status.status === "disconnected" ? "not reachable" : "not checked",
  );
  if (status.status === "unconfigured") {
    setCheck(checkAuthEl, "Credentials", "", "not configured");
  } else if (!status.connected) {
    setCheck(checkAuthEl, "Credentials", "", "not checked");
  } else if (status.authenticated) {
    setCheck(
      checkAuthEl,
      "Credentials",
      "yes",
      provider && !provider.requiresApiKey ? "accepted (not required)" : "accepted",
    );
  } else {
    setCheck(checkAuthEl, "Credentials", "no", "rejected");
  }
  const modelName = provider ? provider.model : "configured model";
  if (status.modelAvailable === true) {
    setCheck(checkModelEl, "Model available", "yes", `"${modelName}" found`);
  } else if (status.modelAvailable === false) {
    setCheck(checkModelEl, "Model available", "no", `"${modelName}" not found`);
  } else {
    setCheck(checkModelEl, "Model available", "", "not checked");
  }
  if (status.inferenceReady) {
    setCheck(checkInferenceEl, "Inference", "yes", "verified");
  } else if ((status.message || "").startsWith("Inference test failed")) {
    setCheck(checkInferenceEl, "Inference", "no", "failed");
  } else {
    setCheck(checkInferenceEl, "Inference", "", "not tested");
  }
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

async function runProviderCheck(providerId, action) {
  const provider = providers.find((p) => p.id === providerId);
  if (!provider) return;
  const token = ++checkToken;
  testing = true;
  testBtnEl.disabled = true;
  inferBtnEl.disabled = true;
  statusBadgeEl.textContent = STATUS_LABELS.checking;
  statusBadgeEl.className = "status checking";
  connMessageEl.textContent = action === "infer" ? "Sending a tiny test prompt…" : "Testing connection…";
  connMessageEl.className = "conn-message checking";
  try {
    const res = await fetch(`/api/providers/${encodeURIComponent(providerId)}/${action}`, {
      method: "POST",
    });
    const data = await res.json().catch(() => ({}));
    if (token !== checkToken) return; // A newer check superseded this one.
    if (!res.ok) {
      renderStatus("error", data.error || `Could not test provider (HTTP ${res.status})`);
      renderChecks(null, provider);
      return;
    }
    renderStatus(data.status, data.message);
    renderChecks(data, provider);
  } catch (err) {
    if (token !== checkToken) return;
    renderStatus("error", `Could not reach the ZenAgentic server: ${err.message}`);
    renderChecks(null, provider);
  } finally {
    if (token === checkToken) {
      testing = false;
      testBtnEl.disabled = busy;
      inferBtnEl.disabled = busy;
    }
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

function clearMessageArea() {
  messagesEl.querySelectorAll(".msg").forEach((el) => el.remove());
  if (emptyEl) emptyEl.style.display = "";
}

function renderConversationSelect(conversations, selectedId) {
  conversationEl.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "New conversation (not saved yet)";
  conversationEl.appendChild(placeholder);
  for (const c of conversations) {
    const opt = document.createElement("option");
    opt.value = c.id;
    opt.textContent = c.messageCount > 0 ? c.title : `${c.title} (empty)`;
    if (c.id === selectedId) opt.selected = true;
    conversationEl.appendChild(opt);
  }
  if (!selectedId) conversationEl.value = "";
  deleteChatEl.disabled = busy || selectedId === null;
}

async function refreshConversations(selectedId = activeConversationId) {
  const res = await fetch("/api/conversations");
  if (!res.ok) throw new Error(`Could not load conversations (HTTP ${res.status})`);
  const data = await res.json();
  renderConversationSelect(data.conversations || [], selectedId);
  return data.conversations || [];
}

async function loadConversation(id) {
  const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  activeConversationId = data.id;
  history.length = 0;
  clearMessageArea();
  for (const m of data.messages || []) {
    if (m.role === "system") continue;
    history.push({ role: m.role, content: m.content });
    const meta =
      m.role === "assistant" && m.provider && m.model ? `${m.provider} · ${m.model}` : undefined;
    addMessage(m.role, m.content, meta);
  }
  if (conversationEl.querySelector(`option[value="${CSS.escape(id)}"]`)) {
    conversationEl.value = id;
  }
  deleteChatEl.disabled = busy;
}

function startNewChat() {
  activeConversationId = null;
  history.length = 0;
  clearMessageArea();
  conversationEl.value = "";
  deleteChatEl.disabled = true;
  inputEl.focus();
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
    renderChecks(null, selected);
    if (selected) void runProviderCheck(selected.id, "test");
  } catch (err) {
    renderStatus("error", `Could not load providers: ${err.message}`);
  }
}

async function loadInitialConversations() {
  try {
    const conversations = await refreshConversations(null);
    if (conversations.length > 0) {
      await loadConversation(conversations[0].id);
    }
  } catch (err) {
    addMessage("error", `Could not load saved conversations: ${err.message}`);
  }
}

async function sendMessage() {
  const text = inputEl.value.trim();
  if (!text || busy) return;
  inputEl.value = "";
  addMessage("user", text);
  history.push({ role: "user", content: text });
  setBusy(true);

  let createdConversation = false;
  try {
    if (!activeConversationId) {
      const createRes = await fetch("/api/conversations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: text.slice(0, 60) }),
      });
      const created = await createRes.json().catch(() => ({}));
      if (!createRes.ok) throw new Error(created.error || `HTTP ${createRes.status}`);
      activeConversationId = created.id;
      createdConversation = true;
      await refreshConversations(activeConversationId);
    }

    const pending = addMessage("assistant", "…", "thinking");
    const body = pending.querySelector("span:last-child");
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: providerEl.value,
          messages: history,
          conversationId: activeConversationId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      body.textContent = data.reply;
      pending.querySelector(".meta").textContent = `${data.provider} · ${data.model}`;
      history.push({ role: "assistant", content: data.reply });
      renderStatus("inference-ready", "Inference ready. The last message was answered successfully.");
      const provider = selectedProvider();
      if (provider) {
        renderChecks(
          {
            connected: true,
            authenticated: true,
            modelAvailable: true,
            inferenceReady: true,
            status: "inference-ready",
            message: "",
          },
          provider,
        );
      }
      await refreshConversations(activeConversationId);
    } catch (err) {
      pending.remove();
      addMessage("error", `Error: ${err.message}`);
      // Keep local history consistent: drop the failed user turn.
      history.pop();
      if (createdConversation && activeConversationId) {
        // Remove the empty conversation created for this failed attempt.
        await fetch(`/api/conversations/${encodeURIComponent(activeConversationId)}`, {
          method: "DELETE",
        }).catch(() => {});
        activeConversationId = null;
        await refreshConversations(null).catch(() => {});
      }
      void runProviderCheck(providerEl.value, "test");
    }
  } catch (err) {
    addMessage("error", `Error: ${err.message}`);
    history.pop();
  } finally {
    setBusy(false);
    inputEl.focus();
  }
}

providerEl.addEventListener("change", () => {
  const provider = selectedProvider();
  renderProviderInfo(provider);
  renderChecks(null, provider);
  if (provider) void runProviderCheck(provider.id, "test");
});

testBtnEl.addEventListener("click", () => {
  void runProviderCheck(providerEl.value, "test");
});

inferBtnEl.addEventListener("click", () => {
  void runProviderCheck(providerEl.value, "infer");
});

conversationEl.addEventListener("change", () => {
  const id = conversationEl.value;
  if (!id) {
    startNewChat();
    return;
  }
  void loadConversation(id).catch((err) => addMessage("error", `Error: ${err.message}`));
});

newChatEl.addEventListener("click", () => {
  if (busy) return;
  startNewChat();
});

deleteChatEl.addEventListener("click", () => {
  const id = activeConversationId;
  if (busy || !id) return;
  if (!window.confirm("Delete this saved conversation?")) return;
  void (async () => {
    try {
      const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      startNewChat();
      const conversations = await refreshConversations(null);
      if (conversations.length > 0) await loadConversation(conversations[0].id);
    } catch (err) {
      addMessage("error", `Could not delete conversation: ${err.message}`);
    }
  })();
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

void loadProviders();
void loadInitialConversations();
inputEl.focus();
