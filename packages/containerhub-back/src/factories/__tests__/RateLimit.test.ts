import assert from 'node:assert/strict'
import test from 'node:test'
import WebSocket from 'ws'
import YogaFastifyServerFactory from '../YogaFastifyServerFactory.js'

process.env.DRAX_DB_ENGINE = 'mongo'

const quota = 300

test('one quota covers REST, GraphQL, health, documentation and SPA', async () => {
    const server = YogaFastifyServerFactory()
    server.fastify.get('/status', async () => 'RUNNING')
    server.fastify.get('/', async () => 'SPA')
    try {
        const routes = [
            {method: 'GET', url: '/status'},
            {method: 'GET', url: '/'},
            {method: 'GET', url: '/documentation'},
            {method: 'GET', url: '/api/services/health'},
            {method: 'POST', url: '/graphql', payload: {query: '{ __typename }'}}
        ]
        for (const route of routes) {
            const response = await server.fastify.inject({...route, remoteAddress: '198.51.100.10'})
            assert.notEqual(response.statusCode, 429)
        }
        for (let requestNumber = routes.length; requestNumber < quota; requestNumber++) {
            const response = await server.fastify.inject({url: '/status', remoteAddress: '198.51.100.10'})
            assert.notEqual(response.statusCode, 429)
        }
        for (const route of [
            ...routes,
            {method: 'POST', url: '/api/auth/login', payload: {}}
        ]) {
            const response = await server.fastify.inject({
                ...route, remoteAddress: '198.51.100.10', headers: {'x-forwarded-for': '203.0.113.99'}
            })
            assert.equal(response.statusCode, 429, `${route.method} ${route.url}`)
            assert.ok(Number(response.headers['retry-after']) > 0)
        }
        const otherClient = await server.fastify.inject({url: '/status', remoteAddress: '198.51.100.11'})
        assert.equal(otherClient.statusCode, 200)
    } finally {
        await server.fastify.close()
    }
})

test('an exhausted HTTP quota rejects the terminal WebSocket handshake', async () => {
    const server = YogaFastifyServerFactory()
    server.fastify.get('/status', async () => 'RUNNING')
    try {
        for (let requestNumber = 0; requestNumber < quota; requestNumber++) {
            const response = await server.fastify.inject({url: '/status'})
            assert.equal(response.statusCode, 200)
        }
        await server.fastify.listen({port: 0, host: '127.0.0.1'})
        const address = server.fastify.server.address()
        assert.ok(address && typeof address !== 'string')
        const socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/docker/terminal`)
        const status = await new Promise<number>((resolve, reject) => {
            const timeout = setTimeout(() => {
                socket.terminate()
                reject(new Error('handshake timed out'))
            }, 3000)
            socket.once('unexpected-response', (_request, response) => {
                clearTimeout(timeout)
                const statusCode = response.statusCode ?? 0
                response.resume()
                response.once('end', () => resolve(statusCode))
                response.once('error', reject)
            })
            socket.once('open', () => {
                clearTimeout(timeout)
                socket.close()
                reject(new Error('WebSocket upgraded despite exhausted quota'))
            })
            socket.once('error', (error) => {
                clearTimeout(timeout)
                reject(error)
            })
        })
        assert.equal(status, 429)
    } finally {
        await server.fastify.close()
    }
})

test('only configured proxy peers may forward distinct client IPs', async () => {
    const previousTrustedProxies = process.env.CONTAINERHUB_TRUSTED_PROXIES
    process.env.CONTAINERHUB_TRUSTED_PROXIES = '127.0.0.1'
    const server = YogaFastifyServerFactory()
    server.fastify.get('/status', async (request: {ip: string}) => ({ip: request.ip}))
    try {
        const untrusted = await server.fastify.inject({
            url: '/status', remoteAddress: '198.51.100.20',
            headers: {'x-forwarded-for': '203.0.113.77'}
        })
        assert.equal(untrusted.json().ip, '198.51.100.20')
        for (let requestNumber = 0; requestNumber < quota; requestNumber++) {
            const response = await server.fastify.inject({
                url: '/status', remoteAddress: '127.0.0.1',
                headers: {'x-forwarded-for': '198.51.100.10'}
            })
            assert.equal(response.statusCode, 200)
            assert.equal(response.json().ip, '198.51.100.10')
        }
        const throttled = await server.fastify.inject({
            url: '/status', remoteAddress: '127.0.0.1',
            headers: {'x-forwarded-for': '198.51.100.10'}
        })
        assert.equal(throttled.statusCode, 429)
        const otherClient = await server.fastify.inject({
            url: '/status', remoteAddress: '127.0.0.1',
            headers: {'x-forwarded-for': '198.51.100.11'}
        })
        assert.equal(otherClient.statusCode, 200)
        assert.equal(otherClient.json().ip, '198.51.100.11')
    } finally {
        await server.fastify.close()
        if (previousTrustedProxies === undefined) delete process.env.CONTAINERHUB_TRUSTED_PROXIES
        else process.env.CONTAINERHUB_TRUSTED_PROXIES = previousTrustedProxies
    }
})
