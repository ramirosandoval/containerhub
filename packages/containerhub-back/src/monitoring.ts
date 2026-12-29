import {MonitoringCollectorFactory} from './modules/monitoring/factory/MonitoringCollectorFactory.js'
import {runMonitoringWorker} from './modules/monitoring/services/MonitoringWorker.js'
import {initializeContainerHubRuntime} from './setup/SetupContainerHub.js'
import {logger} from './Logger.js'

try {
    await initializeContainerHubRuntime()
    await runMonitoringWorker(MonitoringCollectorFactory())
} catch (err) {
    logger.fatal({component: 'monitoring-worker', event: 'monitoring.worker.failed', err}, 'Monitoring worker failed')
    throw new Error('Monitoring worker failed')
}
