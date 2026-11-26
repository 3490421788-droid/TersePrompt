export type ProviderPresetId =
  | "deepseek"
  | "gemini"
  | "openai"
  | "openrouter"
  | "ollama"
  | "custom";

export interface ProviderPreset {
  id: ProviderPresetId;
  label: string;
  baseUrl: string;
  defaultModel: string;
  requiresKey: boolean;
  note: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-flash",
    requiresKey: true,
    note: "支持浏览器直连 CORS，推荐 deepseek-flash",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
    requiresKey: true,
    note: "OpenAI 兼容接口，需使用 Gemini API Key",
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    requiresKey: true,
    note: "官方 OpenAI Chat Completions 接口",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openai/gpt-4o-mini",
    requiresKey: true,
    note: "多模型聚合网关，支持浏览器直接调用",
  },
  {
    id: "ollama",
    label: "本地 Ollama",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "qwen2.5-coder:7b",
    requiresKey: false,
    note: "本地免 Key，启动时需设置 OLLAMA_ORIGINS=*",
  },
  {
    id: "custom",
    label: "自定义兼容接口",
    baseUrl: "",
    defaultModel: "",
    requiresKey: true,
    note: "任意 OpenAI Chat Completions 兼容端点",
  },
];

export function getPresetById(id: ProviderPresetId): ProviderPreset {
  return PROVIDER_PRESETS.find((p) => p.id === id) ?? PROVIDER_PRESETS[0]!;
}
