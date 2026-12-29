import {expect, test, type Page} from '@playwright/test'
import type {Service} from '../src/cruds/ServiceCrud'

const initialServices: Service[] = Array.from({length: 12}, (_, index) => ({
    id: `service-${index + 1}`, name: `team_service_${String(index + 1).padStart(2, '0')}`,
    stack: index < 6 ? 'team' : 'other', ports: [], createdAt: null, updatedAt: null,
    image: {name: 'api', nameWithTag: 'api:1', namespace: null, domain: null, fullname: 'api:1', tag: '1'}
}))

async function mockServices(page: Page) {
    page.on('pageerror', error => { throw error })
    const state = {services: structuredClone(initialServices), requests: [] as Array<{path: string; serviceIds: string[]}>}
    const accessToken = [
        Buffer.from(JSON.stringify({alg: 'none'})).toString('base64url'),
        Buffer.from(JSON.stringify({exp: 4_102_444_800})).toString('base64url'),
        'selection-test'
    ].join('.')
    await page.addInitScript(token => localStorage.setItem('AuthStore', JSON.stringify({
        accessToken: token, authUser: {username: 'selection-test', role: {permissions: ['DOCKER_VIEW', 'DOCKER_RESTART', 'DOCKER_REMOVE']}}
    })), accessToken)
    await page.route('**/api/**', route => route.abort())
    await page.route('**/api/docker/version', route => route.fulfill({json: {}}))
    await page.route('**/api/docker/tasks/*', route => route.fulfill({json: []}))
    await page.route('**/api/docker/nodes', route => route.fulfill({json: []}))
    await page.route('**/api/docker/service/*', async route => {
        const path = new URL(route.request().url()).pathname
        const {serviceIds} = route.request().postDataJSON() as {serviceIds: string[]}
        state.requests.push({path, serviceIds})
        if (path.endsWith('/remove')) state.services = state.services.filter(service => !serviceIds.includes(service.id))
        await route.fulfill({json: serviceIds.map(serviceId => ({serviceId, success: true, warnings: []}))})
    })
    await page.route('**/graphql', route => {
        const {query, variables = {}} = route.request().postDataJSON() as {
            query: string; variables?: {search?: string; page?: number; limit?: number; order?: string; filters?: string}
        }
        if (!query.includes('paginateServices')) return route.fulfill({json: {data: {fetchService: state.services}}})
        const filters = JSON.parse(variables.filters ?? '[]') as Array<{field: string; value: unknown}>
        let matching = state.services.filter(service => service.name.includes(variables.search ?? '')
            && filters.every(filter => !filter.value || filter.field !== 'stack' || service.stack === filter.value))
        if (variables.order === 'desc') matching = [...matching].reverse()
        const pageNumber = variables.page ?? 1
        const limit = variables.limit ?? 10
        return route.fulfill({json: {data: {paginateServices: {
            items: matching.slice((pageNumber - 1) * limit, pageNumber * limit), total: matching.length, page: pageNumber, limit
        }}}})
    })
    await page.goto('/services')
    await expect(page.getByRole('columnheader', {name: 'Nombre del servicio'})).toBeVisible()
    await expect(serviceRows(page)).toHaveCount(10)
    return state
}

const serviceRows = (page: Page) => page.locator('main tbody > tr').filter({has: page.locator('input[type="checkbox"]')})
const selectAll = (page: Page) => page.locator('main thead').getByRole('checkbox')
const restartButton = (page: Page) => page.getByRole('button', {name: /Reiniciar seleccionados/})
const removeButton = (page: Page) => page.getByRole('button', {name: /Eliminar seleccionados/})
const refresh = (page: Page) => page.locator('#crud-refresh-button')

test('repeated row and select-all toggles keep all counters and checkbox states synchronized', async ({page}) => {
    await mockServices(page)
    for (let iteration = 0; iteration < 3; iteration++) {
        await serviceRows(page).first().getByRole('checkbox').check()
        await expectSelection(page, 1)
        await selectAll(page).check()
        await expectSelection(page, 10)
        await serviceRows(page).nth(1).getByRole('checkbox').uncheck()
        await expectSelection(page, 9)
        await selectAll(page).check()
        await selectAll(page).uncheck()
        await expectSelection(page, 0)
    }
})

for (const change of ['search', 'sort', 'page size', 'field filter']) {
    test(`${change} clears selection even if some selected services remain visible`, async ({page}) => {
        await mockServices(page)
        await selectAll(page).check()
        if (change === 'search') await page.getByRole('textbox', {name: 'Buscar'}).fill('team_service_0')
        if (change === 'sort') await page.getByRole('columnheader', {name: 'Nombre del servicio'}).click()
        if (change === 'page size') {
            await page.locator('.v-data-table-footer .v-select').click()
            await page.getByRole('option', {name: '5', exact: true}).click()
        }
        if (change === 'field filter') {
            await page.locator('#crud-filter-button').click()
            await page.locator('#crud-filter-column-ports input').fill('8080')
        }
        await expectSelection(page, 0)
    })
}

test('an empty search has no selectable targets and clearing it does not restore old selection', async ({page}) => {
    await mockServices(page)
    await selectAll(page).check()
    await page.getByRole('textbox', {name: 'Buscar'}).fill('absent')
    await expect(serviceRows(page)).toHaveCount(0)
    await expectSelection(page, 0)
    await expect(selectAll(page)).toBeDisabled()
    await page.getByRole('textbox', {name: 'Buscar'}).fill('')
    await expect(serviceRows(page)).toHaveCount(10)
    await expectSelection(page, 0)
})

test('failed refresh clears selection and recovery cannot revive it', async ({page}) => {
    await mockServices(page)
    await selectAll(page).check()
    await page.route('**/graphql', route => route.fulfill({json: {errors: [{message: 'Inventory unavailable'}]}}))
    await refresh(page).click()
    await expect(page.locator('.v-alert')).toContainText('Inventory unavailable')
    await expect(serviceRows(page)).toHaveCount(0)
    await expectSelection(page, 0)
    await page.unroute('**/graphql')
    await page.route('**/graphql', route => route.fulfill({json: {data: {paginateServices: {items: initialServices.slice(0, 10), total: 12, page: 1, limit: 10}}}}))
    await refresh(page).click()
    await expect(serviceRows(page)).toHaveCount(10)
    await expect(page.locator('.v-alert')).toHaveCount(0)
    await expectSelection(page, 0)
})

test('removing every service on the last page returns to a valid page without ghost selection', async ({page}) => {
    const state = await mockServices(page)
    await page.getByRole('button', {name: 'Página siguiente', exact: true}).click()
    await expect(serviceRows(page)).toHaveCount(2)
    await selectAll(page).check()
    await removeButton(page).click()
    await page.getByRole('dialog').getByRole('button', {name: 'Eliminar', exact: true}).click()
    await expect(serviceRows(page)).toHaveCount(10)
    await expectSelection(page, 0)
    expect(state.requests).toEqual([{path: '/api/docker/service/remove', serviceIds: ['service-11', 'service-12']}])
})

for (const outcome of ['success', 'error']) {
test(`an older search ${outcome} cannot overwrite the latest rows or their selection`, async ({page}) => {
    const state = await mockServices(page)
    let releaseOlderSearch!: () => void
    let markOlderSearchStarted!: () => void
    const olderSearchPending = new Promise<void>(resolve => { releaseOlderSearch = resolve })
    const olderSearchStarted = new Promise<void>(resolve => { markOlderSearchStarted = resolve })
    await page.route('**/graphql', async route => {
        const search = route.request().postDataJSON().variables.search
        if (search === 'team_service_0') {
            markOlderSearchStarted()
            await olderSearchPending
            await route.fulfill({json: outcome === 'error' ? {errors: [{message: 'Stale inventory error'}]}
                : {data: {paginateServices: {items: state.services.slice(0, 9), total: 9, page: 1, limit: 10}}}})
        } else await route.fulfill({json: {data: {paginateServices: {items: [state.services[0]], total: 1, page: 1, limit: 10}}}})
    })
    await page.getByRole('textbox', {name: 'Buscar'}).fill('team_service_0')
    await olderSearchStarted
    await page.getByRole('textbox', {name: 'Buscar'}).fill('team_service_01')
    await expect(serviceRows(page)).toHaveCount(1)
    await serviceRows(page).first().getByRole('checkbox').check()
    const olderResponse = page.waitForResponse(response => response.url().endsWith('/graphql') && response.request().postDataJSON().variables.search === 'team_service_0')
    releaseOlderSearch()
    await (await olderResponse).finished()
    await expect(serviceRows(page)).toHaveCount(1)
    await expectSelection(page, 1)
    await expect(page.locator('main .v-alert.text-error')).toHaveCount(0)
})
}

test('leaving and returning ignores an old in-flight refresh and resets selection', async ({page}) => {
    const state = await mockServices(page)
    await serviceRows(page).first().getByRole('checkbox').check()
    let releaseOldVisit!: () => void
    let markOldVisitStarted!: () => void
    const oldVisitPending = new Promise<void>(resolve => { releaseOldVisit = resolve })
    const oldVisitStarted = new Promise<void>(resolve => { markOldVisitStarted = resolve })
    let heldOldVisit = false
    await page.route('**/graphql', async route => {
        if (!route.request().postDataJSON().query.includes('paginateServices') || heldOldVisit) return route.fallback()
        heldOldVisit = true
        markOldVisitStarted()
        await oldVisitPending
        await route.fulfill({json: {data: {paginateServices: {items: [state.services[0]], total: 1, page: 1, limit: 10}}}})
    })
    await refresh(page).click()
    await oldVisitStarted
    await page.locator('.v-app-bar-title').click()
    await expect(page).toHaveURL(/\/$/)
    await page.goBack()
    await expect(serviceRows(page)).toHaveCount(10)
    await expect(serviceRows(page).first().getByRole('checkbox')).toBeEnabled()
    await expectSelection(page, 0)
    const oldResponse = page.waitForResponse(response => response.url().endsWith('/graphql') && response.request().postDataJSON().query.includes('paginateServices'))
    releaseOldVisit()
    await (await oldResponse).finished()
    await expect(serviceRows(page)).toHaveCount(10)
    await expectSelection(page, 0)
})

async function expectSelection(page: Page, count: number) {
    await expect(serviceRows(page).locator('input:checked')).toHaveCount(count)
    if (count) {
        await expect(restartButton(page)).toHaveText(`Reiniciar seleccionados (${count})`)
        await expect(removeButton(page)).toHaveText(`Eliminar seleccionados (${count})`)
        const visibleCount = await serviceRows(page).count()
        await expect(selectAll(page)).toHaveJSProperty('checked', count === visibleCount)
        if (count < visibleCount) await expect(selectAll(page)).toHaveAttribute('aria-checked', 'mixed')
        else await expect(selectAll(page)).not.toHaveAttribute('aria-checked', 'mixed')
    } else {
        await expect(restartButton(page)).toHaveCount(0)
        await expect(removeButton(page)).toHaveCount(0)
        await expect(selectAll(page)).not.toBeChecked()
        await expect(selectAll(page)).not.toHaveAttribute('aria-checked', 'mixed')
    }
}

test('refresh preserves selection by service ID when metadata changes and select-all clears it completely', async ({page}) => {
    const state = await mockServices(page)
    await serviceRows(page).first().getByRole('checkbox').check()
    await expectSelection(page, 1)
    state.services[0]!.updatedAt = '2026-10-01T12:00:00Z'
    const refreshed = page.waitForResponse(response => response.url().endsWith('/graphql') && response.request().postDataJSON().query.includes('paginateServices'))
    await refresh(page).click()
    await refreshed
    await expectSelection(page, 1)
    await selectAll(page).check()
    await expectSelection(page, 10)
    await selectAll(page).uncheck()
    await expectSelection(page, 0)
})

test('a service removed outside the page does not leave a ghost selection or reselect when it returns', async ({page}) => {
    const state = await mockServices(page)
    await serviceRows(page).first().getByRole('checkbox').check()
    const removedService = state.services.shift()!
    await refresh(page).click()
    await expect(serviceRows(page).first()).toContainText('team_service_02')
    await expectSelection(page, 0)
    state.services.unshift(removedService)
    await refresh(page).click()
    await expect(serviceRows(page).first()).toContainText('team_service_01')
    await expectSelection(page, 0)
})

test('moving between pages clears selection instead of retaining invisible targets', async ({page}) => {
    await mockServices(page)
    await selectAll(page).check()
    await expectSelection(page, 10)
    await page.getByRole('button', {name: 'Página siguiente', exact: true}).click()
    await expect(serviceRows(page)).toHaveCount(2)
    await expectSelection(page, 0)
    await selectAll(page).check()
    await expectSelection(page, 2)
    await page.getByRole('button', {name: 'Página anterior', exact: true}).click()
    await expect(serviceRows(page)).toHaveCount(10)
    await expectSelection(page, 0)
})

for (const action of ['restart', 'remove'] as const) {
    test(`${action} cancellation preserves selection and single/bulk submissions clear it`, async ({page}) => {
        const state = await mockServices(page)
        for (const count of [1, 3]) {
            for (let index = 0; index < count; index++) await serviceRows(page).nth(index).getByRole('checkbox').check()
            await expectSelection(page, count)
            await (action === 'restart' ? restartButton(page) : removeButton(page)).click()
            await page.getByRole('dialog').getByRole('button', {name: 'Cancelar'}).click()
            await expectSelection(page, count)
            const selectedNames = await serviceRows(page).filter({has: page.locator('input:checked')}).locator('.service-chip--name').allTextContents()
            await (action === 'restart' ? restartButton(page) : removeButton(page)).click()
            await expect(page.getByRole('dialog').locator('.v-chip')).toHaveText(selectedNames)
            await page.getByRole('dialog').getByRole('button', {name: action === 'restart' ? 'Reiniciar' : 'Eliminar', exact: true}).click()
            await expectSelection(page, 0)
            await expect(serviceRows(page).first().getByRole('checkbox')).toBeEnabled()
            expect(state.requests.at(-1)?.serviceIds).toHaveLength(count)
            expect(new Set(state.requests.at(-1)?.serviceIds).size).toBe(count)
            for (const name of selectedNames) await expect(page.locator('.v-alert')).toContainText(name)
        }
        expect(state.requests).toHaveLength(2)
    })

    for (const failure of ['partial', 'transport']) {
        test(`${action} ${failure} failure reports each target and leaves no stale selection`, async ({page}) => {
            const state = await mockServices(page)
            await page.route(`**/api/docker/service/${action}`, async route => {
                const {serviceIds} = route.request().postDataJSON() as {serviceIds: string[]}
                state.requests.push({path: `/api/docker/service/${action}`, serviceIds})
                if (failure === 'transport') return route.fulfill({status: 500, json: {message: 'Mutation unavailable'}})
                if (action === 'remove') state.services = state.services.filter(service => service.id !== serviceIds[0])
                await route.fulfill({json: serviceIds.map((serviceId, index) => ({serviceId, success: index === 0, warnings: [], error: index ? 'Service unavailable' : undefined}))})
            })
            await serviceRows(page).first().getByRole('checkbox').check()
            await serviceRows(page).nth(1).getByRole('checkbox').check()
            await (action === 'restart' ? restartButton(page) : removeButton(page)).click()
            await page.getByRole('dialog').getByRole('button', {name: action === 'restart' ? 'Reiniciar' : 'Eliminar', exact: true}).click()
            await expect(page.locator('.v-alert')).toContainText('team_service_01')
            await expect(page.locator('.v-alert')).toContainText('team_service_02')
            await expect(page.locator('.v-alert')).toContainText(failure === 'partial' ? 'Service unavailable' : 'error.server')
            await expectSelection(page, 0)
            await expect(serviceRows(page).first().getByRole('checkbox')).toBeEnabled()
            expect(state.requests).toEqual([{path: `/api/docker/service/${action}`, serviceIds: ['service-1', 'service-2']}])
        })
    }

    test(`${action} confirmation is cancelled when a selected service disappears`, async ({page}) => {
        const state = await mockServices(page)
        await serviceRows(page).first().getByRole('checkbox').check()
        await serviceRows(page).nth(1).getByRole('checkbox').check()
        await (action === 'restart' ? restartButton(page) : removeButton(page)).click()
        await expect(page.getByRole('dialog')).toContainText('team_service_01')
        await expect(serviceRows(page).first().getByRole('checkbox')).toBeDisabled()
        state.services.shift()
        await refresh(page).evaluate(button => (button as HTMLButtonElement).click())
        await expect(serviceRows(page).first()).toContainText('team_service_02')
        await expect(page.getByRole('dialog')).toHaveCount(0)
        await expectSelection(page, 1)
        expect(state.requests).toEqual([])
    })

    test(`${action} locks selection and both actions until mutation and refresh finish`, async ({page}) => {
        const state = await mockServices(page)
        let releaseMutation!: () => void
        const mutationPending = new Promise<void>(resolve => { releaseMutation = resolve })
        await page.route(`**/api/docker/service/${action}`, async route => {
            state.requests.push({path: `/api/docker/service/${action}`, serviceIds: route.request().postDataJSON().serviceIds})
            await mutationPending
            await route.fulfill({json: [{serviceId: 'service-1', success: true, warnings: []}]})
        })
        await serviceRows(page).first().getByRole('checkbox').check()
        await (action === 'restart' ? restartButton(page) : removeButton(page)).click()
        const dialog = page.getByRole('dialog')
        const confirm = dialog.getByRole('button', {name: action === 'restart' ? 'Reiniciar' : 'Eliminar', exact: true})
        await confirm.click()
        await expect.poll(() => state.requests.length).toBe(1)
        // A queued/programmatic click must not bypass the busy guard.
        await confirm.evaluate(button => (button as HTMLButtonElement).click())
        await expect(serviceRows(page).nth(1).getByRole('checkbox')).toBeDisabled()
        await expect(selectAll(page)).toBeDisabled()
        await expect(restartButton(page)).toBeDisabled()
        await expect(removeButton(page)).toBeDisabled()
        await expect(confirm).toBeDisabled()
        await expect(dialog.getByRole('button', {name: 'Cancelar'})).toBeDisabled()
        let releaseRefresh!: () => void
        const refreshPending = new Promise<void>(resolve => { releaseRefresh = resolve })
        await page.route('**/graphql', async route => {
            await refreshPending
            await route.fulfill({json: {data: {paginateServices: {items: state.services.slice(0, 10), total: 12, page: 1, limit: 10}}}})
        })
        releaseMutation()
        await expect(dialog).toHaveCount(0)
        await expect(serviceRows(page).first().getByRole('checkbox')).toBeDisabled()
        releaseRefresh()
        await expect(serviceRows(page).first().getByRole('checkbox')).toBeEnabled()
        await expectSelection(page, 0)
        expect(state.requests).toEqual([{path: `/api/docker/service/${action}`, serviceIds: ['service-1']}])
        await selectAll(page).check()
        await selectAll(page).uncheck()
        await expectSelection(page, 0)
    })
}
