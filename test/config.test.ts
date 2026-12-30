import test from "node:test";
import assert from "node:assert/strict";
import { buildProviderConfigs, loadConfig, parseDotEnv, publicProviders } from "../src/config.js";

test("parseDotEnv handles comments, quotes and blank lines", () => {
  const parsed = parseDotEnv(
    [
      "# comment",
      "",
      "FOO=bar",
      'QUOTED="hello world"',
      "SINGLE='x=y'",
      "EMPTY=",
      "not a pair",
    ].join("\n"),
  );
  assert.deepEqual(parsed, {
    FOO: "bar",
    QUOTED: "hello world",
    SINGLE: "x=y",
    EMPTY: "",
  });
});

test("provider availability follows API key presence", () => {
  const providers = buildProviderConfigs({ DEEPSEEK_API_KEY: "sk-test" });
  const byId = Object.fromEntries(providers.map((p) => [p.id, p]));
  assert.equal(byId["local-qwen"]!.available, true);
  assert.equal(byId["ollama"]!.available, true);
  assert.equal(byId["ollama"]!.category, "local");
  assert.equal(byId["ollama"]!.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(byId["deepseek"]!.available, true);
  assert.equal(byId["openai"]!.available, false);
  assert.equal(byId["claude"]!.available, false);
  assert.equal(byId["anthropic"], undefined);
  assert.equal(byId["claude"]!.kind, "anthropic");
});

test("buildProviderConfigs applies defaults and overrides", () => {
  const providers = buildProviderConfigs({
    LOCAL_BASE_URL: "http://192.168.1.5:8080/v1",
    LOCAL_MODEL: "qwen-custom",
  });
  const local = providers.find((p) => p.id === "local-qwen")!;
  assert.equal(local.baseUrl, "http://192.168.1.5:8080/v1");
  assert.equal(local.model, "qwen-custom");
  assert.equal(local.kind, "openai-compatible");
});

test("loadConfig validates PORT and exposes no secrets publicly", () => {
  assert.throws(() => loadConfig({ PORT: "abc" }), /Invalid PORT/);
  const config = loadConfig({
    PORT: "4321",
    HOST: "0.0.0.0",
    DEFAULT_PROVIDER: "deepseek",
    DEEPSEEK_API_KEY: "secret-key",
  });
  assert.equal(config.port, 4321);
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.defaultProvider, "deepseek");
  const pub = publicProviders(config);
  assert.equal(JSON.stringify(pub).includes("secret-key"), false);
  const local = pub.find((p) => p.id === "local-qwen")!;
  assert.equal(local.requiresApiKey, false);
  assert.equal(local.hasApiKey, false);
  assert.equal(local.baseUrl, "http://127.0.0.1:8080/v1");
  const deepseek = pub.find((p) => p.id === "deepseek")!;
  assert.equal(deepseek.requiresApiKey, true);
  assert.equal(deepseek.hasApiKey, true);
  assert.equal(deepseek.apiKeyEnv, "DEEPSEEK_API_KEY");
  assert.equal("apiKey" in deepseek, false);
});

test("parseDotEnv strips optional leading export prefix", () => {
  const parsed = parseDotEnv(
    [
      "export OPENAI_API_KEY=sk-example-123",
      '  export  ANTHROPIC_API_KEY="sk-ant-456"  ',
      "PLAIN=ok",
    ].join("\n"),
  );
  assert.deepEqual(parsed, {
    OPENAI_API_KEY: "sk-example-123",
    ANTHROPIC_API_KEY: "sk-ant-456",
    PLAIN: "ok",
  });
});

test("claude provider accepts ANTHROPIC_API_KEY fallback and reports active env var", () => {
  const withAnthropic = buildProviderConfigs({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const claudeFromAlias = withAnthropic.find((p) => p.id === "claude")!;
  assert.equal(claudeFromAlias.available, true);
  assert.equal(claudeFromAlias.apiKey, "sk-ant-test");
  assert.equal(claudeFromAlias.apiKeyEnv, "ANTHROPIC_API_KEY");

  const withBoth = buildProviderConfigs({
    CLAUDE_API_KEY: "sk-claude-primary",
    ANTHROPIC_API_KEY: "sk-ant-fallback",
  });
  const claudePrimary = withBoth.find((p) => p.id === "claude")!;
  assert.equal(claudePrimary.apiKey, "sk-claude-primary");
  assert.equal(claudePrimary.apiKeyEnv, "CLAUDE_API_KEY");
});

