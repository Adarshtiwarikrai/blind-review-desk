/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" serves the API from the MSW mock handlers instead of the real backend. */
  readonly VITE_API_MOCK?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
