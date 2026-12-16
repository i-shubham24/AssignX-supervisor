/// <reference types="vite/client" />

declare const __PORTAL_DEMO__: boolean;

interface ImportMetaEnv {
  readonly VITE_BACKEND_MODE?: string;
  readonly VITE_DEMO_MODE?: string;
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_APP_ENV?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
