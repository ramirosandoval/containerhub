import assert from 'node:assert/strict'
import test from 'node:test'
import {loginError} from '../loginError'

test('login surfaces the backend message key hidden by the generic server error', () => {
    const wrapped = Object.assign(new Error('error.server'), {error: {body: {i18nMessage: 'error.ldapUnavailable'}}})
    assert.equal((loginError(wrapped) as Error).message, 'error.ldapUnavailable')
})

test('login keeps errors without a backend message key', () => {
    const plain = new Error('error.network')
    assert.equal(loginError(plain), plain)
})
