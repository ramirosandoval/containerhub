import assert from 'node:assert/strict'
import test from 'node:test'
import Fastify from 'fastify'
import type {FastifyBaseLogger} from 'fastify'
import pino from 'pino'
import {configureHttpLogging, loggerOptions} from '../Logger.js'

// Security contract, not a test for every log message.
test('operational logging keeps correlation and error codes without credentials or request payloads', async () => {
    const logLines: string[] = []
    const capturedLogger: FastifyBaseLogger = pino({...loggerOptions, level: 'info'}, {write: (line: string) => { logLines.push(line) }})
    const server = Fastify({loggerInstance: capturedLogger, disableRequestLogging: true})
    configureHttpLogging(server)
    const sensitiveValue = 'credential-that-must-not-reach-logs'
    const providerError = Object.assign(new Error(sensitiveValue), {
        code: 'ECONNREFUSED', statusCode: 503,
        cause: new Error(sensitiveValue), body: {password: sensitiveValue}
    })
    server.get('/health', async () => ({ok: true}))
    server.post('/operations/:serviceId', async () => { throw providerError })
    try {
        assert.equal((await server.inject(`/health?token=${sensitiveValue}`)).statusCode, 200)
        assert.equal(logLines.length, 0, 'healthy polling stays out of INFO')
        const response = await server.inject({
            method: 'POST', url: `/operations/${sensitiveValue}?password=${sensitiveValue}`,
            headers: {authorization: `Bearer ${sensitiveValue}`, 'x-api-key': sensitiveValue},
            payload: {password: sensitiveValue, env: [sensitiveValue], variables: {secret: sensitiveValue}}
        })
        assert.equal(response.statusCode, 503)
        assert.equal(logLines.length, 1, 'one failed request produces one operational summary')
        const failure = JSON.parse(logLines[0]!)
        assert.equal(failure.level, 50)
        assert.equal(failure.route, '/operations/:serviceId')
        assert.equal(failure.err.code, 'ECONNREFUSED')
        assert.equal(typeof failure.reqId, 'string')
        assert.equal(typeof failure.durationMs, 'number')
        capturedLogger.info({password: sensitiveValue, token: sensitiveValue, variables: {secret: sensitiveValue}}, 'Redaction defense')
        assert.ok(!logLines.join('').includes(sensitiveValue))
        assert.equal(providerError.message, sensitiveValue, 'logging does not alter provider errors')
    } finally {
        await server.close()
    }
})
