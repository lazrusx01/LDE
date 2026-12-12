import { describe, expect, it } from "vite-plus/test";
import { SecretProviderId, type SecretReference } from "@lde/contracts";

import {
  API_PROVIDER_KEY_ENV_VAR,
  API_PROVIDER_PRESETS,
  buildApiProviderEnvironment,
  parseApiProviderModelIds,
  validateApiProviderDraft,
  type ApiProviderDraft,
} from "./apiProviders.ts";

const preset = (id: string) => {
  const found = API_PROVIDER_PRESETS.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`missing preset ${id}`);
  return found;
};

const draft = (id: string, overrides: Partial<ApiProviderDraft> = {}): ApiProviderDraft => {
  const selected = preset(id);
  return {
    preset: selected,
    apiKey: "secret-key",
    baseUrl: selected.kind === "compatible" ? selected.baseUrl : "",
    models: selected.kind === "compatible" ? selected.suggestedModels : [],
    displayName: "",
    ...overrides,
  };
};

describe("apiProviders", () => {
  it("splits model ids on lines and commas, dropping blanks and repeats", () => {
    expect(parseApiProviderModelIds(" a, b\nb\n\n c ,")).toEqual(["a", "b", "c"]);
  });

  it("turns a built-in preset into its key variable and nothing else", () => {
    expect(buildApiProviderEnvironment(draft("groq", { apiKey: "  gsk_1  " }))).toEqual([
      { name: "GROQ_API_KEY", value: "gsk_1", sensitive: true },
    ]);
  });

  it("keeps the key out of the generated config of a compatible preset", () => {
    const environment = buildApiProviderEnvironment(draft("deepseek"));
    const config = environment.find((variable) => variable.name === "OPENCODE_CONFIG_CONTENT");
    expect(config?.sensitive).toBe(false);
    expect(String(config?.value)).not.toContain("secret-key");
    expect(JSON.parse(String(config?.value))).toEqual({
      provider: {
        lde_deepseek: {
          npm: "@ai-sdk/openai-compatible",
          name: "DeepSeek",
          options: {
            baseURL: "https://api.deepseek.com/v1",
            apiKey: `{env:${API_PROVIDER_KEY_ENV_VAR}}`,
          },
          models: {
            "deepseek-chat": { name: "deepseek-chat" },
            "deepseek-reasoner": { name: "deepseek-reasoner" },
          },
        },
      },
    });
    expect(environment.find((variable) => variable.name === API_PROVIDER_KEY_ENV_VAR)).toEqual({
      name: API_PROVIDER_KEY_ENV_VAR,
      value: "secret-key",
      sensitive: true,
    });
  });

  it("keeps a secret reference intact in the sensitive environment variable", () => {
    const secret: SecretReference = {
      provider: SecretProviderId.make("onepassword"),
      reference: "op://AI/DeepSeek/API key",
    };
    const apiEnvironment = buildApiProviderEnvironment(draft("deepseek", { apiKey: secret }));
    expect(apiEnvironment.find((variable) => variable.name === API_PROVIDER_KEY_ENV_VAR)).toEqual({
      name: API_PROVIDER_KEY_ENV_VAR,
      value: secret,
      sensitive: true,
    });
    expect(validateApiProviderDraft(draft("deepseek", { apiKey: secret }))).toBeNull();
  });

  it("sends no key for a local endpoint that needs none", () => {
    const environment = buildApiProviderEnvironment(
      draft("ollama", { apiKey: "", models: ["qwen2.5-coder:7b"] }),
    );
    expect(environment.map((variable) => variable.name)).toEqual(["OPENCODE_CONFIG_CONTENT"]);
    expect(
      JSON.parse(String(environment[0]?.value)).provider.lde_ollama.options.apiKey,
    ).toBeUndefined();
  });

  it("names the first thing missing from a draft", () => {
    expect(validateApiProviderDraft(draft("groq", { apiKey: " " }))).toBe("apiKeyRequired");
    expect(validateApiProviderDraft(draft("groq"))).toBeNull();
    expect(validateApiProviderDraft(draft("custom", { baseUrl: "" }))).toBe("baseUrlRequired");
    expect(validateApiProviderDraft(draft("custom", { baseUrl: "ftp://host" }))).toBe(
      "baseUrlInvalid",
    );
    expect(
      validateApiProviderDraft(draft("custom", { baseUrl: "https://user:pass@x.test/v1" })),
    ).toBe("baseUrlInvalid");
    expect(validateApiProviderDraft(draft("custom", { baseUrl: "https://x.test/v1" }))).toBe(
      "modelsRequired",
    );
    expect(validateApiProviderDraft(draft("together", { models: ["m"], apiKey: "" }))).toBe(
      "apiKeyRequired",
    );
    expect(validateApiProviderDraft(draft("ollama", { apiKey: "", models: ["m"] }))).toBeNull();
  });
});
