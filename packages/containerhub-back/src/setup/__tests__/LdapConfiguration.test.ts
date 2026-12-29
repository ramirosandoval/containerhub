import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {DraxConfig} from '@drax/common-back'
import SetupContainerHub from '../SetupContainerHub.js'

test('startup rejects an invalid LDAP role mapping only when LDAP is enabled', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'containerhub-ldap-config-'))
    const run = async (enabled: string) => {
        DraxConfig.set('DRAX_LDAP_ENABLED', enabled)
        DraxConfig.set('DRAX_LDAP_ROLE_MAPPING', 'not-json')
        Object.assign(process.env, {
            DRAX_DB_ENGINE: 'sqlite',
            DRAX_SQLITE_FILE: join(directory, 'identity.sqlite'),
            DRAX_JWT_SECRET: 'test-only-ldap-secret',
            DRAX_APIKEY_SECRET: 'test-only-ldap-api-key-secret',
            CONTAINERHUB_BOOTSTRAP_ENABLED: 'false'
        })
        await SetupContainerHub()
    }
    try {
        await assert.rejects(() => run('true'))
        await run('false')
    } finally {
        await rm(directory, {recursive: true, force: true})
    }
})
