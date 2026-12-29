import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test, {mock} from 'node:test'
import {AuthUtils, UserServiceFactory} from '@drax/identity-back'
import {LdapServiceFactory} from '@drax/ldap-back'
import YogaFastifyServerFactory from '../../factories/YogaFastifyServerFactory.js'
import SetupContainerHub from '../SetupContainerHub.js'

const localUser = {username: 'localadmin', password: 'Local.Password-123'}
const directoryUser = {username: 'directory.user', password: 'Directory.Password-123'}

async function closedPort(): Promise<number> {
    const listener = createServer()
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
    const {port} = listener.address() as {port: number}
    await new Promise((resolve) => listener.close(resolve))
    return port
}

test('the shared login delegates to LDAP with ContainerHub roles and local fallback', async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'containerhub-ldap-'))
    const previousEnvironment = {...process.env}
    const repository = (LdapServiceFactory() as any).repository
    let groups: string[] = []
    let server: ReturnType<typeof YogaFastifyServerFactory> | undefined

    const login = (credentials: {username: string; password: string}) =>
        server!.fastify.inject({method: 'POST', url: '/api/auth/login', payload: credentials})
    const directoryLogin = async (memberOf: string[]) => {
        groups = memberOf
        const response = await login(directoryUser)
        assert.equal(response.statusCode, 200, response.body)
        return (AuthUtils.verifyToken(response.json().accessToken) as {roleName: string}).roleName
    }

    try {
        Object.assign(process.env, {
            DRAX_DB_ENGINE: 'sqlite',
            DRAX_SQLITE_FILE: join(directory, 'identity.sqlite'),
            DRAX_JWT_SECRET: 'test-only-ldap-secret',
            DRAX_APIKEY_SECRET: 'test-only-ldap-api-key-secret',
            CONTAINERHUB_BOOTSTRAP_ENABLED: 'true',
            CONTAINERHUB_BOOTSTRAP_NAME: 'Local Administrator',
            CONTAINERHUB_BOOTSTRAP_USERNAME: localUser.username,
            CONTAINERHUB_BOOTSTRAP_PASSWORD: localUser.password,
            CONTAINERHUB_BOOTSTRAP_EMAIL: 'local-admin@example.com',
            CONTAINERHUB_BOOTSTRAP_PHONE: '+15550000000',
            DRAX_LDAP_ENABLED: 'true',
            DRAX_LDAP_URL: `ldap://127.0.0.1:${await closedPort()}`,
            DRAX_LDAP_USERS_DN: 'ou=People,dc=example,dc=test',
            DRAX_LDAP_GROUPS_DN: 'ou=group,dc=example,dc=test',
            DRAX_LDAP_ROLE_MAPPING: '{"sudo":"Admin","developers":"Desarrollo"}',
            DRAX_LDAP_DEFAULT_ROLE: 'Soporte'
        })
        await SetupContainerHub()
        server = YogaFastifyServerFactory()

        await context.test('local accounts keep working while the directory is unreachable', async () => {
            const response = await login(localUser)
            assert.equal(response.statusCode, 200, response.body)
        })

        await context.test('an unreachable directory is reported as unavailable', async () => {
            const response = await login(directoryUser)
            assert.equal(response.statusCode, 503)
            assert.match(response.body, /error\.ldapUnavailable/)
        })

        await context.test('directory groups resolve to seeded roles on every login', async () => {
            const directoryMock = mock.method(repository, 'authenticate', async () => ({
                dn: `cn=${directoryUser.username},ou=People,dc=example,dc=test`,
                username: directoryUser.username,
                name: 'Directory User',
                email: 'directory.user@example.com',
                groups
            }))
            try {
                assert.equal(await directoryLogin(['developers', 'sudo']), 'Admin')
                assert.equal(await directoryLogin(['developers']), 'Desarrollo')
                assert.equal(await directoryLogin(['qa']), 'QA')
                assert.equal(await directoryLogin([]), 'Soporte')
            } finally {
                directoryMock.mock.restore()
            }
            const stored = await UserServiceFactory().findByUsernameWithPassword(directoryUser.username)
            assert.equal(stored?.authProvider, 'LDAP')
            assert.ok(!stored?.password)
        })
    } finally {
        await server?.fastify.close()
        for (const variable of Object.keys(process.env)) if (!(variable in previousEnvironment)) delete process.env[variable]
        Object.assign(process.env, previousEnvironment)
        await rm(directory, {recursive: true, force: true})
    }
})
