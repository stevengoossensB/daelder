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

/** Where somebody makes an API key. */
export const KEY_PAGES: Record<Exclude<AiProvider, 'local'>, string> = {
  anthropic: 'https://platform.claude.com/keys/api-keys',
  openai: 'https://platform.openai.com/api-keys',
};

/** A model that a ChatGPT account may use (BE54). */
export interface ChatGptModel {
  slug: string;
  name: string;
}

/** Why signing in with ChatGPT did not work. The code is in the address of the settings page, the sentence is not. */
export const SIGN_IN_PROBLEMS = {
  declined: 'Je hebt de toestemming in ChatGPT geweigerd. Er is niets veranderd.',
  no_plan: 'Je bent aangemeld, maar Daelder kreeg geen toestemming om je ChatGPT-abonnement te gebruiken. Meld je opnieuw aan en sta dat toe, of gebruik een API-sleutel.',
  expired: 'Deze aanmelding is verlopen, al gebruikt of hoort bij een andere administratie. Begin opnieuw.',
  other_account: 'Je koos een ander ChatGPT-account dan het gekoppelde. Ontkoppel eerst het oude account.',
  unreachable: 'OpenAI is niet bereikbaar. Controleer de internetverbinding en probeer het opnieuw.',
  failed: 'Aanmelden met ChatGPT is mislukt. Probeer het opnieuw, of gebruik een API-sleutel.',
} as const;
export type SignInProblem = keyof typeof SIGN_IN_PROBLEMS;
