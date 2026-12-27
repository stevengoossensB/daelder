/** The AI providers and models to choose from. Also used in the browser: no imports from the server. */

export const AI_PROVIDERS = ['anthropic', 'openai', 'local'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const PROVIDER_NAMES: Record<AiProvider, string> = { anthropic: 'Claude (Anthropic)', openai: 'OpenAI', local: 'Alleen op deze computer' };

export const DEFAULT_EXTRACTION_MODEL = 'claude-sonnet-5-5';
export const DEFAULT_OPENAI_MODEL = 'gpt-6.1-terra';

/** Suggestions, the default first; any other model of the provider can be typed in. */
export const SUGGESTED_MODELS: Record<Exclude<AiProvider, 'local'>, readonly string[]> = {
  anthropic: [DEFAULT_EXTRACTION_MODEL, 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5'],
  openai: [DEFAULT_OPENAI_MODEL, 'gpt-6.2-sol', 'gpt-6-luna'],
};
