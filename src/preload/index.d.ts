import type { CatchwordApi } from '../shared/api'

declare global {
  interface Window {
    api: CatchwordApi
  }
}

export {}
