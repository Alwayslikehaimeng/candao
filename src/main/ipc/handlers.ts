import { registerVideoHandlers } from './video-handlers'
import { registerCrawlerHandlers } from './crawler-handlers'
import { registerSystemHandlers } from './system-handlers'
import { registerWorkflowHandlers } from './workflow-handlers'
import { registerRankingHandlers } from './ranking-handlers'
import { registerVaultHandlers } from './vault-handlers'

export function registerIpcHandlers(): void {
  registerVideoHandlers()
  registerCrawlerHandlers()
  registerSystemHandlers()
  registerWorkflowHandlers()
  registerRankingHandlers()
  registerVaultHandlers()
}
