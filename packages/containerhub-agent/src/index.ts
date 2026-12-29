import {startAgent} from './server.js'
import {logger} from './Logger.js'

startAgent().catch((error: unknown) => {
    logger.fatal({event: 'agent.startup_failed', err: error}, 'Agent startup failed')
    process.exitCode = 1
})
