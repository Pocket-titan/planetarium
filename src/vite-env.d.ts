/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Link to the source repository, shown in the About dialog (set by the deploy workflow). */
  readonly VITE_REPO_URL?: string;
}
