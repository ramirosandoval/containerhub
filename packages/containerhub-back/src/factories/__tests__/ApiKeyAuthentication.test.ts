import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test, {mock} from 'node:test'
import type {LightMyRequestResponse} from 'fastify'

process.env.DRAX_APIKEY_CACHE_TTL = '1'

let serviceListRequests = 0
class DockerStub {
    listServices() {
        serviceListRequests += 1
        return Promise.resolve([])
    }
}
const dockerMock = mock.module('dockerode', {defaultExport: DockerStub})
test.after(() => dockerMock.restore())

const {default: SetupContainerHub} = await import('../../setup/SetupContainerHub.js')
const {default: YogaFastifyServerFactory} = await import('../YogaFastifyServerFactory.js')

type LoginResponse = {accessToken?: string}
type UserApiKeyResponse = {_id?: string; secret?: string}
type ServiceQueryResponse = {data?: {fetchService: null | unknown[]}; errors?: unknown[]}

test('authenticates JWT and API keys through REST and GraphQL and rejects invalid or revoked keys', async () => {
    const temporaryDirectory = await mkdtemp(join(tmpdir(), 'containerhub-api-key-'))
    const previousEnvironment = {...process.env}
    let server: ReturnType<typeof YogaFastifyServerFactory> | undefined
    try {
        Object.assign(process.env, {
            DRAX_DB_ENGINE: 'sqlite',
            DRAX_SQLITE_FILE: join(temporaryDirectory, 'identity.sqlite'),
            DRAX_JWT_SECRET: 'test-only-jwt-secret',
            DRAX_APIKEY_SECRET: 'test-only-api-key-secret',
            DRAX_APIKEY_CACHE_TTL: '1',
            CONTAINERHUB_BOOTSTRAP_ENABLED: 'true',
            CONTAINERHUB_BOOTSTRAP_NAME: 'API-key test administrator',
            CONTAINERHUB_BOOTSTRAP_USERNAME: 'api-key-test-admin',
            CONTAINERHUB_BOOTSTRAP_PASSWORD: 'ContainerHub.Test-123',
            CONTAINERHUB_BOOTSTRAP_EMAIL: 'api-key-test-admin@example.invalid',
            CONTAINERHUB_BOOTSTRAP_PHONE: '+15555550100'
        })
        await SetupContainerHub()
        server = YogaFastifyServerFactory()

        const loginResponse = await server.fastify.inject({
            method: 'POST',
            url: '/api/auth/login',
            payload: {username: 'api-key-test-admin', password: 'ContainerHub.Test-123'}
        })
        assert.equal(loginResponse.statusCode, 200)
        const {accessToken} = loginResponse.json() as LoginResponse
        assert.ok(accessToken)

        const createKeyResponse = await server.fastify.inject({
            method: 'POST',
            url: '/api/user-api-keys',
            headers: {authorization: `Bearer ${accessToken}`},
            payload: {name: 'factory authentication test', ipv4: [], ipv6: []}
        })
        assert.equal(createKeyResponse.statusCode, 200)
        const createdApiKey = createKeyResponse.json() as UserApiKeyResponse
        assert.ok(createdApiKey._id)
        assert.ok(createdApiKey.secret)

        const jwtResponse = await server.fastify.inject({
            method: 'GET',
            url: '/api/services/health',
            headers: {authorization: `Bearer ${accessToken}`}
        })
        assert.equal(jwtResponse.statusCode, 200)

        const apiKeyResponse = await server.fastify.inject({
            method: 'GET',
            url: '/api/services/health',
            headers: {'x-api-key': createdApiKey.secret}
        })
        assert.equal(apiKeyResponse.statusCode, 200)

        const legacyBearerApiKeyResponse = await server.fastify.inject({
            method: 'GET',
            url: '/api/services/health',
            headers: {authorization: `Bearer ${createdApiKey.secret}`}
        })
        assert.equal(legacyBearerApiKeyResponse.statusCode, 200)

        const authenticatedHeaders: Array<Record<string, string>> = [
            {authorization: `Bearer ${accessToken}`},
            {'x-api-key': createdApiKey.secret},
            {authorization: `Bearer ${createdApiKey.secret}`}
        ]
        for (const headers of authenticatedHeaders) {
            const graphqlResponse: LightMyRequestResponse = await server.fastify.inject({
                method: 'POST', url: '/graphql', headers,
                payload: {query: '{ fetchService { id } }'}
            })
            assert.equal(graphqlResponse.statusCode, 200)
            assert.deepEqual(graphqlResponse.json(), {data: {fetchService: []}})
        }
        assert.equal(serviceListRequests, authenticatedHeaders.length)

        const anonymousResponse = await server.fastify.inject({method: 'GET', url: '/api/services/health'})
        assert.equal(anonymousResponse.statusCode, 401)

        const invalidKeyResponse = await server.fastify.inject({
            method: 'GET',
            url: '/api/services/health',
            headers: {'x-api-key': '00000000-0000-4000-8000-000000000000'}
        })
        assert.equal(invalidKeyResponse.statusCode, 401)

        const invalidBearerKeyResponse = await server.fastify.inject({
            method: 'GET', url: '/api/services/health',
            headers: {authorization: 'Bearer 00000000-0000-4000-8000-000000000000'}
        })
        assert.equal(invalidBearerKeyResponse.statusCode, 401)

        const invalidJwtResponse = await server.fastify.inject({
            method: 'GET', url: '/api/services/health',
            headers: {authorization: 'Bearer header.payload.signature'}
        })
        assert.equal(invalidJwtResponse.statusCode, 401)

        const unauthenticatedHeaders: Array<Record<string, string>> = [
            {},
            {'x-api-key': '00000000-0000-4000-8000-000000000000'},
            {authorization: 'Bearer 00000000-0000-4000-8000-000000000000'}
        ]
        for (const headers of unauthenticatedHeaders) {
            const graphqlResponse: LightMyRequestResponse = await server.fastify.inject({
                method: 'POST', url: '/graphql', headers,
                payload: {query: '{ fetchService { id } }'}
            })
            const graphqlBody = graphqlResponse.json<ServiceQueryResponse>()
            assert.deepEqual(graphqlBody.data, {fetchService: null})
            assert.equal(graphqlBody.errors?.length, 1)
        }
        assert.equal(serviceListRequests, authenticatedHeaders.length)

        const deleteKeyResponse = await server.fastify.inject({
            method: 'DELETE',
            url: `/api/user-api-keys/${createdApiKey._id}`,
            headers: {authorization: `Bearer ${accessToken}`}
        })
        assert.equal(deleteKeyResponse.statusCode, 200)
        await new Promise((resolve) => setTimeout(resolve, 25))

        const revokedKeyResponse = await server.fastify.inject({
            method: 'GET',
            url: '/api/services/health',
            headers: {'x-api-key': createdApiKey.secret}
        })
        assert.equal(revokedKeyResponse.statusCode, 401)

        const revokedLegacyBearerResponse = await server.fastify.inject({
            method: 'GET',
            url: '/api/services/health',
            headers: {authorization: `Bearer ${createdApiKey.secret}`}
        })
        assert.equal(revokedLegacyBearerResponse.statusCode, 401)

        for (const headers of authenticatedHeaders.slice(1)) {
            const graphqlResponse: LightMyRequestResponse = await server.fastify.inject({
                method: 'POST', url: '/graphql', headers,
                payload: {query: '{ fetchService { id } }'}
            })
            const graphqlBody = graphqlResponse.json<ServiceQueryResponse>()
            assert.deepEqual(graphqlBody.data, {fetchService: null})
            assert.equal(graphqlBody.errors?.length, 1)
        }
        assert.equal(serviceListRequests, authenticatedHeaders.length)

        const jwtAfterRevocationResponse = await server.fastify.inject({
            method: 'GET', url: '/api/services/health',
            headers: {authorization: `Bearer ${accessToken}`}
        })
        assert.equal(jwtAfterRevocationResponse.statusCode, 200)
    } finally {
        await server?.fastify.close()
        process.env = previousEnvironment
        await rm(temporaryDirectory, {recursive: true, force: true})
    }
})