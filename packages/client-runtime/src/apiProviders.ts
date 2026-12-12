// What the "Add API provider" form turns into an OpenCode provider instance.
import type { ProviderInstanceEnvironmentVariable, SecretReference } from "@lde/contracts";
import { mFallback, msg, type Msg } from "gt-i18n";

/** Presets OpenCode already knows by name: its own env var turns the provider on and fills its models. */
interface BuiltInApiProviderPreset {
  readonly kind: "builtin";
  readonly id: string;
  readonly label: string | Msg;
  readonly envVar: string;
  readonly keyUrl: string;
}

/** Any OpenAI-compatible endpoint: LDE writes the provider block and the user names the models. */
interface CompatibleApiProviderPreset {
  readonly kind: "compatible";
  readonly id: string;
  readonly label: string | Msg;
  readonly baseUrl: string;
  readonly keyRequired: boolean;
  readonly suggestedModels: ReadonlyArray<string>;
  readonly keyUrl: string | null;
}

export type ApiProviderPreset = BuiltInApiProviderPreset | CompatibleApiProviderPreset;

export const API_PROVIDER_PRESETS: ReadonlyArray<ApiProviderPreset> = [
  {
    kind: "builtin",
    id: "groq",
    label: msg`Groq`,
    envVar: "GROQ_API_KEY",
    keyUrl: "https://console.groq.com/keys",
  },
  {
    kind: "builtin",
    id: "nvidia",
    label: msg`NVIDIA NIM`,
    envVar: "NVIDIA_API_KEY",
    keyUrl: "https://build.nvidia.com/settings/api-keys",
  },
  {
    kind: "builtin",
    id: "openrouter",
    label: msg`OpenRouter`,
    envVar: "OPENROUTER_API_KEY",
    keyUrl: "https://openrouter.ai/keys",
  },
  {
    kind: "compatible",
    id: "deepseek",
    label: msg`DeepSeek`,
    baseUrl: "https://api.deepseek.com/v1",
    keyRequired: true,
    suggestedModels: ["deepseek-chat", "deepseek-reasoner"],
    keyUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    kind: "compatible",
    id: "together",
    label: msg`Together AI`,
    baseUrl: "https://api.together.xyz/v1",
    keyRequired: true,
    suggestedModels: [],
    keyUrl: "https://api.together.ai/settings/api-keys",
  },
  {
    kind: "compatible",
    id: "ollama",
    label: msg`Ollama (local)`,
    baseUrl: "http://localhost:11434/v1",
    keyRequired: false,
    suggestedModels: [],
    keyUrl: null,
  },
  {
    kind: "compatible",
    id: "custom",
    label: msg`Custom OpenAI-compatible`,
    baseUrl: "",
    keyRequired: true,
    suggestedModels: [],
    keyUrl: null,
  },
];

export const OPENCODE_INSTALL_COMMANDS = [
  "curl -fsSL https://opencode.ai/install | bash",
  "npm install -g opencode-ai",
] as const;

/** Holds the user's key for the compatible presets; the generated config only refers to it. */
export const API_PROVIDER_KEY_ENV_VAR = "LDE_API_PROVIDER_KEY";

const CONFIG_ENV_VAR = "OPENCODE_CONFIG_CONTENT";

export interface ApiProviderDraft {
  readonly preset: ApiProviderPreset;
  readonly apiKey: string | SecretReference;
  readonly baseUrl: string;
  readonly models: ReadonlyArray<string>;
  readonly displayName: string;
}

export type ApiProviderDraftProblem =
  | "apiKeyRequired"
  | "baseUrlRequired"
  | "baseUrlInvalid"
  | "modelsRequired"
  | "localServerRequired";

export function parseApiProviderModelIds(text: string): ReadonlyArray<string> {
  return [
    ...new Set(
      text
        .split(/[\n,]/u)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  ];
}

export function findApiProviderPreset(id: string): ApiProviderPreset | undefined {
  return API_PROVIDER_PRESETS.find((preset) => preset.id === id);
}

export function validateApiProviderDraft(draft: ApiProviderDraft): ApiProviderDraftProblem | null {
  const { preset } = draft;
  const apiKeyPresent = typeof draft.apiKey === "string" ? draft.apiKey.trim().length > 0 : true;
  if (preset.kind === "builtin") {
    return apiKeyPresent ? null : "apiKeyRequired";
  }
  const baseUrl = draft.baseUrl.trim();
  if (baseUrl.length === 0) return "baseUrlRequired";
  try {
    const url = new URL(baseUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.hostname.length === 0 ||
      url.username.length > 0 ||
      url.password.length > 0
    ) {
      return "baseUrlInvalid";
    }
  } catch {
    return "baseUrlInvalid";
  }
  if (preset.keyRequired && !apiKeyPresent) return "apiKeyRequired";
  if (draft.models.length === 0) return "modelsRequired";
  return null;
}

/**
 * The environment of the OpenCode instance an API provider becomes. The key is a sensitive
 * variable, so the server stores it apart from settings; the config text only names that variable.
 */
export function buildApiProviderEnvironment(
  draft: ApiProviderDraft,
): ReadonlyArray<ProviderInstanceEnvironmentVariable> {
  const { preset } = draft;
  const apiKey = typeof draft.apiKey === "string" ? draft.apiKey.trim() : draft.apiKey;
  const hasApiKey = typeof apiKey === "string" ? apiKey.length > 0 : true;
  if (preset.kind === "builtin") {
    return [{ name: preset.envVar, value: apiKey, sensitive: true }];
  }
  const providerId = `lde_${preset.id}`;
  const options: Record<string, string> = { baseURL: draft.baseUrl.trim() };
  if (hasApiKey) options.apiKey = `{env:${API_PROVIDER_KEY_ENV_VAR}}`;
  const config = {
    provider: {
      [providerId]: {
        npm: "@ai-sdk/openai-compatible",
        name: draft.displayName.trim() || mFallback(preset.label),
        options,
        models: Object.fromEntries(draft.models.map((model) => [model, { name: model }])),
      },
    },
  };
  return [
    { name: CONFIG_ENV_VAR, value: JSON.stringify(config), sensitive: false },
    ...(hasApiKey ? [{ name: API_PROVIDER_KEY_ENV_VAR, value: apiKey, sensitive: true }] : []),
  ];
}
