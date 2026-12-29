const messagesEl = document.getElementById("messages");
const emptyEl = document.getElementById("empty");
const providerEl = document.getElementById("provider");
const formEl = document.getElementById("composer");
const inputEl = document.getElementById("input");
const sendEl = document.getElementById("send");
const clearEl = document.getElementById("clear");

/** Conversation history sent to the backend (role/content only). */
const history = [];
let busy = false;

function setBusy(value) {
  busy = value;
  sendEl.disabled = value;
  inputEl.disabled = value;
  providerEl.disabled = value;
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
    providerEl.innerHTML = "";
    for (const p of data.providers) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.available ? `${p.label} — ${p.model}` : `${p.label} (not configured)`;
      if (!p.available) opt.disabled = true;
      if (p.id === data.defaultProvider) opt.selected = true;
      providerEl.appendChild(opt);
    }
    if (!providerEl.value) {
      const first = data.providers.find((p) => p.available);
      if (first) providerEl.value = first.id;
    }
  } catch (err) {
    addMessage("error", `Could not load providers: ${err.message}`);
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
  } catch (err) {
    pending.remove();
    addMessage("error", `Error: ${err.message}`);
    // Keep history consistent: remove the failed user turn so retry works cleanly.
    history.pop();
  } finally {
    setBusy(false);
    inputEl.focus();
  }
}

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
