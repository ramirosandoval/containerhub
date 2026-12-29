import SetupContainerHub from './setup/SetupContainerHub.js'
import YogaFastifyServerFactory from './factories/YogaFastifyServerFactory.js'
import {registerFrontendStatic} from './servers/FrontendStatic.js'
import {taskMonitorizationsManager} from './modules/monitoring/services/TaskMonitorizationManager.js'
import {logger} from './Logger.js'

let server: ReturnType<typeof YogaFastifyServerFactory> | undefined
try {
    logger.info({event: 'backend.starting'}, 'Starting ContainerHub backend')
    await SetupContainerHub()
    server = YogaFastifyServerFactory()
    if (process.env.CONTAINERHUB_FRONT_DIR) {
        await registerFrontendStatic(server.fastify, process.env.CONTAINERHUB_FRONT_DIR)
    }
    await taskMonitorizationsManager.start()
    server.fastify.get('/status', async () => 'RUNNING')
    const port = Number(process.env.DRAX_PORT ?? 9998)
    await server.start(port)
    logger.info({event: 'backend.ready', port: server.fastify.server.address().port}, 'ContainerHub backend ready')
} catch (err) {
    logger.fatal({event: 'backend.startup.failed', err}, 'ContainerHub backend failed to start')
    taskMonitorizationsManager.stop()
    await server?.fastify.close()
    throw new Error('ContainerHub backend failed to start')
}
