/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where the control plane lives. Set at build time or by the container's entrypoint. */
  readonly VITE_API_URL?: string;
  readonly VITE_PRODUCT_NAME?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** The version and commit this console was built from, set by vite.config.ts. */
declare const __APP_BUILD__: { version: string; commit: string };
