export function loginError(error: unknown): unknown {
    const messageKey = (error as {error?: {body?: {i18nMessage?: unknown}}})?.error?.body?.i18nMessage
    return typeof messageKey === 'string' && messageKey ? new Error(messageKey) : error
}
