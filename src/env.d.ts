/** package.json version, injected by Vite `define`. */
declare const __APP_VERSION__: string

interface ImportMetaEnv {
  /** Push server (worker/) base URL, no trailing slash; empty = notifications are not offered. */
  readonly VITE_PUSH_API_URL?: string
}
