import assert from 'node:assert/strict'
import test, {mock} from 'node:test'
import pino from 'pino'
import {logger, loggerOptions} from '../../../Logger.js'
import type {MonitoringService} from '../services/MonitoringService.js'
import type {MonitoringSampleService} from '../services/MonitoringSampleService.js'

const loggedEntries: Record<string, unknown>[] = []
const capturedLogger = pino({...loggerOptions, level: 'debug', timestamp: false}, {
    write: (line: string) => { loggedEntries.push(JSON.parse(line)) }
})
const childLoggerMock = mock.method(logger, 'child', (bindings: {component: string}) => capturedLogger.child(bindings))
const {MonitoringCollector} = await import('../services/MonitoringCollector.js')
childLoggerMock.mock.restore()

const configuration = {
    _id: 'monitoring-configuration', serviceId: 'service-id', serviceName: 'service-name', serviceStack: 'stack',
    type: 'permanent', status: 'monitoring', collectionInterval: '15s', collectionType: 'global',
    since: null, until: null, holdingTime: 1
}
const metrics = {
    sampledAt: '2026-09-17T14:40:00.000Z',
    cpuUsage: {cpuPercentage: 50, cpuCoreQuantity: 2},
    memoryUsage: {memoryTotalUsage: 1024, memoryLimitUsage: 2048},
    ioUsage: {readIoBytes: 1, writeIoBytes: 2},
    networksUsage: []
}
const now = new Date('2026-09-17T14:40:00.000Z')

test('monitoring collector logs persisted sample count at DEBUG', async () => {
    loggedEntries.length = 0
    const collector = new MonitoringCollector(
        {fetchAll: async () => [configuration]} as MonitoringService,
        {record: async () => undefined, prune: async () => 0} as unknown as MonitoringSampleService,
        async () => [{task: {id: 'running-task', nodeId: 'manager', state: 'running'}, metrics}]
    )
    try {
        assert.deepEqual(await collector.collect(now), {recorded: 1, failures: []})
        assert.deepEqual(loggedEntries, [{
            level: 20, component: 'monitoring.collector', event: 'monitoring.collection.completed',
            recorded: 1, failures: 0, msg: 'Monitoring collection completed'
        }])
    } finally {
        await collector.stop()
    }
})

test('monitoring collector logs one safe service error without task statistics', async () => {
    loggedEntries.length = 0
    const collector = new MonitoringCollector(
        {fetchAll: async () => [configuration]} as MonitoringService,
        {record: async () => undefined, prune: async () => 0} as unknown as MonitoringSampleService,
        async () => { throw Object.assign(new Error('secret-bearing provider message'), {code: 'ECONNREFUSED'}) }
    )
    try {
        assert.deepEqual(await collector.collect(now), {recorded: 0, failures: ['service-id']})
        assert.deepEqual(loggedEntries, [{
            level: 50, component: 'monitoring.collector', event: 'monitoring.collection.failed',
            serviceId: 'service-id', serviceName: 'service-name', err: {type: 'Error', code: 'ECONNREFUSED'},
            msg: 'Monitoring collection failed'
        }, {
            level: 20, component: 'monitoring.collector', event: 'monitoring.collection.completed',
            recorded: 0, failures: 1, msg: 'Monitoring collection completed'
        }])
    } finally {
        await collector.stop()
    }
})
