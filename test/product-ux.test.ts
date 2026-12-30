import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const appJs = fs.readFileSync(path.resolve("public/app.js"), "utf8");

test("Agents view separates basics from collapsed specialist/runtime settings and explains roles", () => {
  assert.match(appJs, /const AGENT_ROLE_HINTS = \{/);
  assert.match(appJs, /id="agentRoleHint"/);
  assert.match(appJs, /<details class="advanced" id="agentAdvanced"/);
  assert.match(appJs, /Specialist, access &amp; runtime settings/);
  assert.match(appJs, /Executable in Projects/);
  assert.match(appJs, /Profile only/);
});

test("Settings promotes execution/budget limits and removes duplicated provider/model/runtime/integration CRUD forms", () => {
  const settingsStart = appJs.indexOf("function renderSettings()");
  const registryStart = appJs.indexOf("function registrySectionHtml(");
  const registryEnd = appJs.indexOf("function routingPreviewHtml(");
  assert.ok(settingsStart > 0 && registryStart > settingsStart && registryEnd > registryStart);

  const settingsFn = appJs.slice(settingsStart, registryStart);
  const registryFn = appJs.slice(registryStart, registryEnd);

  assert.match(settingsFn, /id="orchForm"/);
  assert.match(settingsFn, /data-goto="models"/);
  assert.match(settingsFn, /data-goto="integrations"/);

  assert.equal(registryFn.includes('id="orchForm"'), false);
  assert.equal(registryFn.includes('id="providerForm"'), false);
  assert.equal(registryFn.includes('id="modelForm"'), false);
  assert.equal(registryFn.includes('id="runtimeForm"'), false);
  assert.equal(registryFn.includes('id="integrationForm"'), false);
});

test("Models provider form explains .env API-key setup and guards against pasted secret values", () => {
  assert.match(appJs, /How API keys work:/);
  assert.match(appJs, /ANTHROPIC_API_KEY/);
  assert.match(appJs, /Enter the environment variable NAME/);
  assert.match(appJs, /if \(apiKeyEnvInput\.value\.trim\(\)\) requiresKeySelect\.value = "1"/);
});

test("Model registry cards distinguish profile enabled, provider config, reachability, and local-only discovery", () => {
  assert.match(appJs, /profile: enabled/);
  assert.match(appJs, /profile: disabled/);
  assert.match(appJs, /provider: missing \$\{prov\.apiKeyEnv/);
  assert.match(appJs, /provider: local endpoint \(no key required\)/);
  assert.match(appJs, /reachable: not checked/);
  assert.match(appJs, /local server: not checked \(preset profile\)/);
  assert.match(appJs, /local server: model reported/);
  assert.match(appJs, /local server: model not reported/);
});

test("Disabled models are filtered out of Agents and Settings selectors and cleared from Chat selection on disable", () => {
  assert.match(appJs, /\.filter\(\(m\) => m\.enabled \|\| m\.id === editing\?\.modelRegistryId\)/);
  assert.match(appJs, /const enabledModels = models\.filter\(\(m\) => m\.enabled\);/);
  assert.match(appJs, /if \(!enabled && state\.chat\.registryModelId === id\)/);
  assert.match(appJs, /state\.registryModels = state\.registry\.models \|\| \[\];/);
});

test("Chat error attribution tracks original provider/model/timestamp and marks earlier-turn or unavailable attribution", () => {
  assert.match(appJs, /function chatErrorMetaText\(m, idx, total\)/);
  assert.match(appJs, /Earlier turn error · attribution unavailable/);
  assert.match(appJs, /Earlier turn error/);
  assert.match(appJs, /Request error/);
  assert.match(appJs, /providerId: targetProviderId/);
  assert.match(appJs, /modelId: targetModelId/);
});

