import {expect, test, type Page} from '@playwright/test'

const inspection = {
    ID: 'clipboard-task',
    Spec: {ContainerSpec: {Image: 'example.invalid/app:1', Args: ['línea uno\nlínea dos']}}
}

async function openInspection(page: Page, path = '/inspect/clipboard-task'): Promise<void> {
    const accessToken = [
        Buffer.from(JSON.stringify({alg: 'none'})).toString('base64url'),
        Buffer.from(JSON.stringify({exp: 4_102_444_800})).toString('base64url'),
        'task-inspect-clipboard-test'
    ].join('.')
    await page.addInitScript(token => localStorage.setItem('AuthStore', JSON.stringify({
        accessToken: token, authUser: {username: 'clipboard-test', role: {permissions: ['DOCKER_VIEW']}}
    })), accessToken)
    page.on('pageerror', error => { throw error })
    await page.route('**/api/**', route => route.abort())
    await page.route('**/graphql', route => route.abort())
    await page.route('**/api/docker/version', route => route.fulfill({json: {}}))
    await page.route('**/api/docker/task/clipboard-task/inspect', route => route.fulfill({json: inspection}))
    await page.goto(path)
    await expect(page.locator('.inspect-heading')).toContainText(inspection.ID)
    await page.getByRole('tab', {name: 'JSON', exact: true}).click()
    await expect(page.locator('.inspect-json')).toHaveText(JSON.stringify(inspection, null, 2))
}

for (const clipboardMode of ['available', 'unavailable', 'rejected'] as const) {
    test(`copies the complete task JSON when Clipboard API is ${clipboardMode}`, async ({page, context, baseURL}) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        if (clipboardMode === 'unavailable') {
            await page.route('http://clipboard.test/**', async route => {
                const requestedUrl = new URL(route.request().url())
                const response = await route.fetch({url: new URL(requestedUrl.pathname + requestedUrl.search, baseURL).href})
                await route.fulfill({response})
            })
        }
        await openInspection(page, clipboardMode === 'unavailable' ? 'http://clipboard.test/inspect/clipboard-task' : undefined)
        if (clipboardMode === 'unavailable') {
            expect(await page.evaluate(() => window.isSecureContext)).toBe(false)
            expect(await page.evaluate(() => typeof navigator.clipboard)).toBe('undefined')
        } else if (clipboardMode === 'rejected') {
            await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
                configurable: true, value: () => Promise.reject(new Error('Clipboard API denied'))
            }))
        }
        const copyButton = page.getByRole('button', {name: 'Copiar JSON', exact: true})
        await copyButton.click()
        await expect(page.getByText('JSON copiado.', {exact: true})).toBeVisible()
        await expect(copyButton).toBeFocused()
        await expect(page.locator('textarea')).toHaveCount(0)
        const clipboardReader = await context.newPage()
        await clipboardReader.route('**/clipboard-check', route => route.fulfill({contentType: 'text/html', body: '<!doctype html><title>Clipboard check</title>'}))
        await clipboardReader.goto(new URL('/clipboard-check', baseURL).href)
        expect(await clipboardReader.evaluate(() => navigator.clipboard.readText())).toBe(JSON.stringify(inspection, null, 2))
        await clipboardReader.close()
    })
}

test('reports failure when both copy mechanisms reject without leaving a temporary control', async ({page}) => {
    await openInspection(page)
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {configurable: true, value: undefined})
        document.execCommand = () => false
    })
    const copyButton = page.getByRole('button', {name: 'Copiar JSON', exact: true})
    await copyButton.click()
    await expect(page.getByText(/No se pudo copiar/)).toBeVisible()
    await expect(page.getByText('JSON copiado.', {exact: true})).toHaveCount(0)
    await expect(copyButton).toBeFocused()
    await expect(page.locator('textarea')).toHaveCount(0)
    await expect(page.locator('.inspect-json')).toHaveText(JSON.stringify(inspection, null, 2))
})
