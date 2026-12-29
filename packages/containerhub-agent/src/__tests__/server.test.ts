import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {constants} from 'node:fs'
import {mkdtemp, open, readFile, rm, symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {buildAgentServer, readAgentServerConfig} from '../server.js'
import type Docker from 'dockerode'
import Fastify from 'fastify'
import type {FastifyBaseLogger} from 'fastify'
import pino from 'pino'
import {configureHttpLogging, loggerOptions} from '../Logger.js'

test('agent HTTP logs omit polling and emit one sanitized failure summary', async () => {
    const records: Record<string, unknown>[] = []
    const captureLogger: FastifyBaseLogger = pino({...loggerOptions, level: 'info'}, {
        write: (line) => { records.push(JSON.parse(line)) }
    })
    const server = Fastify({loggerInstance: captureLogger, disableRequestLogging: true})
    configureHttpLogging(server)
    server.get('/poll', async () => ({ok: true}))
    server.post('/failure', async () => {
        throw Object.assign(new Error('private-error-message'), {
            code: 'EACCES', cause: new Error('private-error-cause'), hostPath: '/private-host-path', password: 'private-password'
        })
    })
    try {
        assert.equal((await server.inject('/poll?token=private-query-token')).statusCode, 200)
        assert.equal(records.length, 0)
        assert.equal((await server.inject({method: 'POST', url: '/failure?token=private-query-token', payload: {password: 'private-password'}})).statusCode, 500)
        assert.equal(records.length, 1)
        assert.equal(records[0]!.event, 'http.completed')
        assert.equal(records[0]!.route, '/failure')
        assert.equal(records[0]!.level, 50)
        assert.deepEqual(records[0]!.err, {type: 'Error', code: 'EACCES'})
        assert.doesNotMatch(JSON.stringify(records), /private-/)
    } finally { await server.close() }
})

test('agent stats validates the container identifier and reads its local daemon', async () => {
    const containerId = 'a'.repeat(64)
    let statsRequests = 0
    const docker = {
        ping: async () => 'OK', listContainers: async () => [],
        getContainer(requestedId: string) {
            assert.equal(requestedId, containerId)
            return {stats: async (options: unknown) => {
                statsRequests++
                assert.deepEqual(options, {stream: false})
                return {id: containerId, read: '2026-09-05T00:00:00Z', cpu_stats: {}, memory_stats: {}}
            }}
        }
    } as unknown as Docker
    const server = buildAgentServer({docker, nodeId: 'worker-1'})
    try {
        const response = await server.inject(`/containers/${containerId}/stats`)
        assert.equal(response.statusCode, 200)
        assert.equal(response.json().nodeId, 'worker-1')
        assert.equal(response.json().stats.id, containerId)
        assert.equal((await server.inject('/containers/not-an-id/stats')).statusCode, 400)
        assert.equal(statsRequests, 1)
    } finally { await server.close() }
})

test('agent rejects an existing FIFO without waiting for a reader', async () => {
    const root = await mkdtemp(join(tmpdir(), 'containerhub-agent-fifo-'))
    const fifo = join(root, 'blocked.fifo')
    execFileSync('mkfifo', [fifo])
    const server = buildAgentServer({
        docker: {ping: async () => 'OK', listContainers: async () => [], getContainer: () => { throw new Error('not used') }},
        nodeId: 'worker-1', hostVolumeRoots: [root]
    })
    const pending = server.inject({method: 'POST', url: '/files', payload: [{hostPath: root, fileName: 'blocked.fifo', fileContent: 'content'}]})
    let timer: NodeJS.Timeout | undefined
    try {
        const response = await Promise.race([pending, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1_000) })])
        assert.ok(response, 'FIFO request must not wait for a reader')
        assert.notEqual(response.statusCode, 200)
    } finally {
        if (timer) clearTimeout(timer)
        const reader = await open(fifo, constants.O_RDONLY | constants.O_NONBLOCK)
        try {
            await pending
            const withReader = await server.inject({method: 'POST', url: '/files', payload: [{hostPath: root, fileName: 'blocked.fifo', fileContent: 'content'}]})
            assert.match(withReader.body, /regular file/)
        } finally {
            await reader.close()
            await server.close()
            await rm(root, {recursive: true, force: true})
        }
    }
})

test('agent health reports the Docker daemon assigned to this node', async () => {
    let pinged = false
    const server = buildAgentServer({
        docker: {ping: async () => { pinged = true; return 'OK' }, listContainers: async () => [], getContainer: () => { throw new Error('not used') }},
        nodeId: 'worker-1'
    })

    try {
        const response = await server.inject({method: 'GET', url: '/health'})

        assert.equal(response.statusCode, 200)
        assert.deepEqual(response.json(), {ok: true, nodeId: 'worker-1'})
        assert.equal(pinged, true)
    } finally {
        await server.close()
    }
})

test('agent startup supports the deployed plaintext transport and rejects partial mTLS', () => {
    assert.throws(() => readAgentServerConfig({NODE_ID: 'worker-1'}), /CONTAINERHUB_HOST_VOLUME_ROOTS/)
    assert.deepEqual(readAgentServerConfig({
        CONTAINERHUB_AGENT_PORT: '9997',
        NODE_ID: 'worker-1',
        CONTAINERHUB_HOST_VOLUME_ROOTS: '/storage,/logs,/storage'
    }).hostVolumeRoots, ['/storage', '/logs'])
    assert.throws(
        () => readAgentServerConfig({
            CONTAINERHUB_AGENT_PORT: '9997',
            NODE_ID: 'worker-1',
            CONTAINERHUB_HOST_VOLUME_ROOTS: 'storage'
        }),
        /CONTAINERHUB_HOST_VOLUME_ROOTS/
    )
    assert.throws(
        () => readAgentServerConfig({
            CONTAINERHUB_AGENT_PORT: '9997',
            NODE_ID: 'worker-1',
            CONTAINERHUB_AGENT_CA_FILE: '/ca.pem'
        }),
        /CONTAINERHUB_AGENT_SERVER_CERT_FILE/
    )
})

test('agent provisions docker-devops host paths only below configured host-volume roots', async () => {
    const hostVolumeRoot = await mkdtemp(join(tmpdir(), 'containerhub-agent-host-volume-'))
    const hostPath = join(hostVolumeRoot, 'multichannel', 'mc-web-vue3')
    const server = buildAgentServer({
        docker: {ping: async () => 'OK', listContainers: async () => [], getContainer: () => { throw new Error('not used') }},
        nodeId: 'worker-1',
        hostVolumeRoots: [hostVolumeRoot]
    })

    try {
        assert.notEqual((await server.inject({method: 'POST', url: '/folders', payload: ['relative']})).statusCode, 200)
        assert.notEqual((await server.inject({method: 'POST', url: '/folders', payload: {hostPath}})).statusCode, 200)
        assert.notEqual((await server.inject({method: 'POST', url: '/files', payload: {hostPath}})).statusCode, 200)
        assert.notEqual((await server.inject({method: 'POST', url: '/files', payload: [{hostPath, fileName: 'bad.txt', fileContent: 1}]})).statusCode, 200)
        assert.equal((await server.inject({method: 'POST', url: '/folders', payload: [hostPath]})).statusCode, 200)
        assert.equal((await server.inject({
            method: 'POST', url: '/files',
            payload: [{
                hostPath,
                containerPath: '/usr/share/nginx/html',
                fileName: 'config.json',
                fileContent: '{"source":"docker-devops"}'
            }]
        })).statusCode, 200)
        assert.equal(await readFile(join(hostPath, 'config.json'), 'utf8'), '{"source":"docker-devops"}')
        await symlink(join(hostVolumeRoot, 'missing'), join(hostVolumeRoot, 'dangling-escape'))
        assert.notEqual((await server.inject({
            method: 'POST', url: '/files',
            payload: [{hostPath: join(hostVolumeRoot, 'dangling-escape'), fileName: 'outside.txt', fileContent: 'content'}]
        })).statusCode, 200)
        assert.notEqual((await server.inject({method: 'POST', url: '/folders', payload: ['/etc/containerhub-test']})).statusCode, 200)
    } finally {
        await server.close()
        await rm(hostVolumeRoot, {recursive: true, force: true})
    }
})

test('agent lists only running containers from its own daemon', async () => {
    const runningContainers = [{
        Id: 'worker-container', Labels: {}, Names: ['/worker'], Image: 'alpine:3.20',
        ImageID: 'image-id', Command: 'sleep 300', Created: 1, Ports: [],
        State: 'running', Status: 'Up', HostConfig: {NetworkMode: 'default'},
        NetworkSettings: {Networks: {}}, Mounts: []
    }]
    const server = buildAgentServer({
        docker: {
            ping: async () => 'OK',
            getContainer: () => { throw new Error('not used') },
            listContainers: async (options: unknown) => {
                assert.deepEqual(options, {all: false})
                return runningContainers
            }
        },
        nodeId: 'worker-1'
    })
    try {
        const response = await server.inject({method: 'GET', url: '/containers/running'})
        assert.equal(response.statusCode, 200)
        assert.deepEqual(response.json(), {nodeId: 'worker-1', containers: runningContainers})
    } finally {
        await server.close()
    }
})
