import assert from 'node:assert/strict'
import test from 'node:test'
import {promoteBearerApiKey} from '../AuthenticationHeaders.js'

const apiKey = '11111111-2222-4333-8444-555555555555'

test('promotes a Bearer API key without rewriting JWT credentials', () => {
    const apiKeyHeaders: Record<string, string> = {authorization: `Bearer ${apiKey}`}
    promoteBearerApiKey(apiKeyHeaders)
    assert.deepEqual(apiKeyHeaders, {'x-api-key': apiKey})

    const jwtHeaders: Record<string, string> = {authorization: 'Bearer header.payload.signature'}
    promoteBearerApiKey(jwtHeaders)
    assert.deepEqual(jwtHeaders, {authorization: 'Bearer header.payload.signature'})
})

test('does not overwrite an explicit API key header', () => {
    const headers: Record<string, string> = {
        authorization: `Bearer ${apiKey}`,
        'x-api-key': 'explicit-key'
    }
    promoteBearerApiKey(headers)
    assert.deepEqual(headers, {authorization: `Bearer ${apiKey}`, 'x-api-key': 'explicit-key'})
})

test('promotes case-insensitive Bearer API keys with whitespace separators', () => {
    for (const authorization of [`bearer ${apiKey}`, `BEARER\t${apiKey}`, `Bearer   ${apiKey}`]) {
        const headers = {authorization}
        promoteBearerApiKey(headers)
        assert.deepEqual(headers, {'x-api-key': apiKey})
    }
})

test('leaves malformed, non-Bearer and array authorization headers unchanged', () => {
    const authorizationHeaders: Array<string | string[] | undefined> = [
        undefined, '', apiKey, `ApiKey ${apiKey}`, `Basic ${apiKey}`,
        `Bearer${apiKey}`, `Bearer ${apiKey} `, ` Bearer ${apiKey}`,
        'Bearer', 'Bearer not-a-key', 'Bearer 11111111-2222-4333-0444-555555555555',
        [`Bearer ${apiKey}`], [`Bearer ${apiKey}`, 'Bearer header.payload.signature']
    ]
    for (const authorization of authorizationHeaders) {
        const headers = {authorization}
        promoteBearerApiKey(headers)
        assert.deepEqual(headers, {authorization})
    }
})

test('preserves explicit string and array API keys alongside JWT or Bearer key authorization', () => {
    for (const explicitApiKey of ['explicit-key', ['explicit-key'], []]) {
        for (const authorization of [`Bearer ${apiKey}`, 'Bearer header.payload.signature']) {
            const headers = {authorization, 'x-api-key': explicitApiKey}
            promoteBearerApiKey(headers)
            assert.deepEqual(headers, {authorization, 'x-api-key': explicitApiKey})
        }
    }
})
