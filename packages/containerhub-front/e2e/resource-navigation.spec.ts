import {expect, test, type Page} from '@playwright/test'

const stackName = 'team-ops'
const selectedNodeId = 'node-worker-selected'
const taskId = 'task-selected'
const services = [
    {id: 'service-selected', name: 'team-ops_web', stack: stackName},
    {id: 'service-other', name: 'other_web', stack: 'other'}
].map(service => ({...service, ports: [], createdAt: null, updatedAt: null,
    image: {name: 'web', nameWithTag: 'web:1', namespace: null, domain: null, fullname: 'web:1', tag: '1'}}))

async function preparePage(page: Page, permissions = ['DOCKER_VIEW', 'DOCKER_NODES_FETCH']): Promise<void> {
    const accessToken = [
        Buffer.from(JSON.stringify({alg: 'none'})).toString('base64url'),
        Buffer.from(JSON.stringify({exp: 4_102_444_800})).toString('base64url'),
        'resource-navigation-test'
    ].join('.')
    await page.addInitScript(({token, grantedPermissions}) => localStorage.setItem('AuthStore', JSON.stringify({
        accessToken: token, authUser: {username: 'resource-navigation-test', role: {permissions: grantedPermissions}}
    })), {token: accessToken, grantedPermissions: permissions})
    page.on('pageerror', error => { throw error })
    await page.route('**/api/**', route => route.abort())
    await page.route('**/api/docker/version', route => route.fulfill({json: {}}))
    await page.route('**/graphql', route => {
        const request = route.request().postDataJSON() as {query: string; variables?: {search?: string; filters?: string}}
        const filters = JSON.parse(request.variables?.filters ?? '[]') as Array<{field: string; operator: string; value: unknown}>
        const matchingServices = services.filter(service => service.name.includes(request.variables?.search ?? '')
            && filters.every(filter => filter.value == null || filter.value === ''
                || (filter.field === 'id' ? service.id === filter.value : filter.field === 'stack' ? service.stack === filter.value : true)))
        return route.fulfill({json: {data: request.query.includes('paginateServices')
            ? {paginateServices: {items: matchingServices, total: matchingServices.length, page: 1, limit: 10}}
            : {fetchService: services}}})
    })
    await page.route('**/api/docker/tasks/service-selected', route => route.fulfill({json: [
        {id: taskId, nodeId: selectedNodeId, state: 'running', containerId: 'container-selected'},
        {id: 'task-unassigned', state: 'pending'}
    ]}))
    await page.route('**/api/docker/nodes', route => route.fulfill({json: [
        {id: selectedNodeId, hostname: 'worker-selected'},
        {id: 'node-worker-other', hostname: 'worker-other'}
    ].map(node => ({...node, ip: '10.0.0.8', role: 'worker', availability: 'active', state: 'ready',
        engine: '27', leader: false, reachability: null, resources: null, agentHealthy: true}))}))
    await page.route(`**/api/docker/task/${taskId}/inspect`, route => route.fulfill({json: {
        ID: taskId, ServiceID: 'service-selected', NodeID: selectedNodeId,
        Status: {State: 'running'}, Spec: {ContainerSpec: {Image: 'web:1'}}
    }}))
    await page.route('**/api/docker/service/service-selected', route => route.fulfill({json: services[0]}))
    await page.route(`**/api/docker/task/${taskId}/stats`, route => route.fulfill({json: {
        task: {id: taskId, nodeId: selectedNodeId, serviceId: 'service-selected'}, metrics: null
    }}))
}

function tableRows(page: Page) {
    return page.getByRole('main').getByRole('table').getByRole('rowgroup').nth(1).getByRole('row')
}

async function expandSelectedService(page: Page): Promise<void> {
    await page.goto('/services')
    await tableRows(page).filter({hasText: services[0].name}).getByRole('button').click()
    await expect(page.getByRole('columnheader', {name: 'Tarea', exact: true})).toBeVisible()
}

test('service stack opens Stacks filtered to the referenced stack', async ({page}) => {
    await preparePage(page)
    await page.goto('/services')
    await page.getByRole('main').getByRole('link', {name: stackName, exact: true}).click()
    await expect(page).toHaveURL(`/stacks?stack=${stackName}`)
    await expect(page.getByRole('textbox', {name: 'Buscar'})).toHaveValue(stackName)
    await expect(tableRows(page)).toHaveCount(1)
    await expect(tableRows(page)).toContainText(stackName)
})

test('Stacks deep link survives reload and search remains editable', async ({page}) => {
    await preparePage(page)
    await page.goto(`/stacks?stack=${stackName}`)
    await expect(page.getByRole('textbox', {name: 'Buscar'})).toHaveValue(stackName)
    await expect(tableRows(page)).toHaveCount(1)
    await page.reload()
    await expect(page.getByRole('textbox', {name: 'Buscar'})).toHaveValue(stackName)
    await expect(tableRows(page)).toHaveCount(1)
    await page.getByRole('textbox', {name: 'Buscar'}).fill('')
    await expect(tableRows(page)).toHaveCount(2)
})

test('task hostname links by stable node ID and filters Nodes', async ({page}) => {
    await preparePage(page)
    await expandSelectedService(page)
    const nodeLink = page.getByRole('link', {name: 'worker-selected', exact: true})
    await expect(nodeLink).toHaveAttribute('href', `/nodes?node=${selectedNodeId}`)
    await nodeLink.click()
    await expect(page.getByRole('textbox', {name: 'Buscar'})).toHaveValue(selectedNodeId)
    await expect(tableRows(page)).toHaveCount(1)
    await expect(tableRows(page)).toContainText('worker-selected')
})

test('task nodes remain text without permission and unassigned nodes have no link', async ({page}) => {
    await preparePage(page, ['DOCKER_VIEW'])
    await expandSelectedService(page)
    const taskTable = page.getByRole('columnheader', {name: 'Tarea', exact: true}).locator('xpath=ancestor::table[1]')
    await expect(taskTable.getByRole('link', {name: 'worker-selected', exact: true})).toHaveCount(0)
    await expect(taskTable.getByRole('row').filter({hasText: taskId})).toContainText('worker-selected')
    const unassignedRow = taskTable.getByRole('row').filter({hasText: 'task-unassigned'})
    await expect(unassignedRow.locator('td').nth(3)).toHaveText('—')
    await expect(unassignedRow.locator('td').nth(3).getByRole('link')).toHaveCount(0)
})

test('task reference opens its existing inspection detail', async ({page}) => {
    await preparePage(page)
    await expandSelectedService(page)
    await page.getByRole('link', {name: taskId, exact: true}).click()
    await expect(page).toHaveURL(`/inspect/${taskId}`)
    await expect(page.locator('.inspect-heading')).toContainText(services[0].name)
})

test('statistics references link to task inspection and Nodes with permission', async ({page}) => {
    await preparePage(page)
    await page.goto(`/statistics/${taskId}`)
    await expect(page.getByRole('link', {name: taskId, exact: true})).toHaveAttribute('href', `/inspect/${taskId}`)
    await page.getByRole('link', {name: selectedNodeId, exact: true}).click()
    await expect(page.getByRole('textbox', {name: 'Buscar'})).toHaveValue(selectedNodeId)
    await expect(tableRows(page)).toHaveCount(1)
})

test('statistics keeps node text without Nodes permission', async ({page}) => {
    await preparePage(page, ['DOCKER_VIEW'])
    await page.goto(`/statistics/${taskId}`)
    await expect(page.locator('.v-card-subtitle')).toContainText(selectedNodeId)
    await expect(page.getByRole('link', {name: selectedNodeId, exact: true})).toHaveCount(0)
})

test('inspection service opens an exact ID filter that survives reload and can be cleared', async ({page}) => {
    await preparePage(page)
    await page.goto(`/inspect/${taskId}`)
    const filteredRequest = page.waitForRequest(request => {
        if (!request.url().endsWith('/graphql')) return false
        const payload = request.postDataJSON() as {variables?: {filters?: string}}
        return (JSON.parse(payload.variables?.filters ?? '[]') as Array<{field: string; operator: string; value: string}>)
            .some(filter => filter.field === 'id' && filter.operator === 'eq' && filter.value === services[0].id)
    })
    await page.getByRole('link', {name: services[0].name, exact: true}).click()
    await filteredRequest
    await expect(page).toHaveURL(`/services?service=${services[0].id}`)
    await expect(page.locator('main > .v-container > .v-card > .v-table > .v-table__wrapper > table > tbody > tr').first()).toContainText(services[0].name)
    await expect(page.getByText(services[1].name, {exact: true})).toHaveCount(0)
    await page.reload()
    await expect(page.getByText(services[0].name, {exact: true})).toBeVisible()
    await expect(page.getByText(services[1].name, {exact: true})).toHaveCount(0)
    await page.locator('#crud-filters-clear-button').click()
    await expect(page.getByText(services[1].name, {exact: true})).toBeVisible()
})

const configuration = {_id: 'configuration-selected', serviceId: services[0].id, serviceName: services[0].name,
    serviceStack: stackName, type: 'permanent', status: 'monitoring', collectionInterval: '15s',
    collectionType: 'replic', since: null, until: null, holdingTime: 30}

async function prepareMonitoring(page: Page): Promise<void> {
    await page.route('**/api/monitoring-configurations**', route => {
        const path = new URL(route.request().url()).pathname
        return route.fulfill({json: path.endsWith('/samples') ? {items: [{
            _id: 'sample-selected', taskId, nodeId: selectedNodeId, sampledAt: '2026-09-01T12:00:00Z',
            metrics: {cpuUsage: {cpuPercentage: 1}, memoryUsage: {memoryTotalUsage: 1024},
                ioUsage: {readIoBytes: 1024, writeIoBytes: 1024}, networksUsage: []}
        }]} : path.endsWith(configuration._id) ? configuration
            : path.endsWith('/statuses') ? [] : {items: [configuration], total: 1, page: 1, limit: 10}})
    })
}

test('monitoring and history use the same service, stack, task and node destinations', async ({page}) => {
    await preparePage(page)
    await prepareMonitoring(page)
    await page.goto('/monitoring')
    await expect(page.getByRole('link', {name: services[0].name, exact: true})).toHaveAttribute('href', `/services?service=${services[0].id}`)
    await page.getByRole('button', {name: `Historial de monitoreo ${services[0].name}`}).click()
    await expect(page.getByRole('link', {name: stackName, exact: true})).toHaveAttribute('href', `/stacks?stack=${stackName}`)
    await expect(page.getByRole('link', {name: taskId, exact: true})).toHaveAttribute('href', `/inspect/${taskId}`)
    await page.getByRole('link', {name: selectedNodeId, exact: true}).click()
    await expect(page.getByRole('textbox', {name: 'Buscar'})).toHaveValue(selectedNodeId)
})

test('monitoring creation references open separately without losing the dialog selection', async ({page, context}) => {
    await preparePage(page, ['DOCKER_VIEW', 'DOCKER_MONITORING_CREATE'])
    await prepareMonitoring(page)
    await page.goto('/monitoring')
    await page.getByRole('button', {name: 'Configurar servicios', exact: true}).click()
    const dialog = page.getByRole('dialog')
    const serviceRow = dialog.getByRole('row').filter({hasText: services[0].name})
    await serviceRow.getByRole('checkbox').check()
    const serviceLink = dialog.getByRole('link', {name: services[0].name, exact: true})
    await expect(serviceLink).toHaveAttribute('href', `/services?service=${services[0].id}`)
    const [servicePage] = await Promise.all([context.waitForEvent('page'), serviceLink.click()])
    await expect(servicePage).toHaveURL(`/services?service=${services[0].id}`)
    await expect(dialog).toBeVisible()
    await expect(serviceRow.getByRole('checkbox')).toBeChecked()
    await servicePage.close()
})

test('task monitorization references use stable IDs and permission-gated node links', async ({page}) => {
    await preparePage(page)
    await page.route('**/api/task-monitorizations**', route => route.fulfill({json: {items: [{
        _id: 'monitoring-task-selected', date: '2026-09-01T12:00:00Z', status: 'running',
        taskId, nodeId: selectedNodeId, nodeName: 'worker-selected', serviceId: services[0].id,
        serviceName: services[0].name, modifiedBy: null
    }], total: 1, page: 1, limit: 10}}))
    await page.goto('/tasks-monitorization')
    await expect(page.getByRole('link', {name: taskId, exact: true})).toHaveAttribute('href', `/inspect/${taskId}`)
    await expect(page.getByRole('link', {name: services[0].name, exact: true})).toHaveAttribute('href', `/services?service=${services[0].id}`)
    await page.getByRole('link', {name: 'worker-selected', exact: true}).click()
    await expect(page.getByRole('textbox', {name: 'Buscar'})).toHaveValue(selectedNodeId)
})

test('cluster node and image references preserve their destinations', async ({page}) => {
    await preparePage(page)
    await page.route('**/api/docker/cluster', route => route.fulfill({json: {nodesQuantity: 1, servicesQuantity: 2, tasksQuantity: 1}}))
    await page.route('**/api/docker/nodes-and-tasks', route => route.fulfill({json: [{
        id: selectedNodeId, hostname: 'worker-selected', state: 'ready', role: 'worker', resources: null,
        tasks: [{id: taskId, state: 'running', image: services[0].image, updatedAt: '2026-09-01T12:00:00Z'}]
    }]}))
    await page.goto('/cluster')
    const nodeLink = page.getByRole('link', {name: 'worker-selected', exact: true})
    await expect(nodeLink).toHaveAttribute('href', `/nodes?node=${selectedNodeId}`)
    await page.getByRole('row').filter({hasText: 'worker-selected'}).getByRole('button').click()
    await expect(page.getByRole('link', {name: 'web:1', exact: true})).toHaveAttribute('href', '/registry-images?repository=web&tag=1')
    await nodeLink.click()
    await expect(page.getByRole('textbox', {name: 'Buscar'})).toHaveValue(selectedNodeId)
})

test('ghost image names link to Registry while image IDs remain plain text', async ({page}) => {
    await preparePage(page)
    const imageId = `sha256:${'a'.repeat(64)}`
    await page.route('**/api/docker/ghostContainers', route => route.fulfill({json: [
        {Id: 'ghost-named', Image: 'web:1', NodeID: selectedNodeId, Created: 1},
        {Id: 'ghost-id', Image: imageId, NodeID: selectedNodeId, Created: 1}
    ]}))
    await page.goto('/ghost-containers')
    await expect(page.getByRole('link', {name: 'web:1', exact: true})).toHaveAttribute('href', '/registry-images?repository=web&tag=1')
    await expect(page.getByRole('link', {name: imageId, exact: true})).toHaveCount(0)
    await expect(page.getByText(imageId, {exact: true})).toBeVisible()
})

test('logs and terminal link to inspection only when the target permission is granted', async ({page}) => {
    await preparePage(page, ['DOCKER_VIEW', 'DOCKER_LOGS', 'DOCKER_TERMINAL'])
    await page.goto(`/logs/${taskId}?service=${services[0].name}&serviceId=${services[0].id}`)
    await expect(page.locator('.v-card-subtitle')).toBeVisible({timeout: 15_000})
    await expect(page.getByRole('link', {name: taskId, exact: true})).toHaveAttribute('href', `/inspect/${taskId}`)
    await expect(page.getByRole('link', {name: services[0].name, exact: true})).toHaveAttribute('href', `/services?service=${services[0].id}`)
    await page.goto(`/terminal/${taskId}`)
    await page.getByRole('link', {name: taskId, exact: true}).click()
    await expect(page).toHaveURL(`/inspect/${taskId}`)
})

test('logs and terminal keep task text without the inspection permission', async ({page}) => {
    await preparePage(page, ['DOCKER_LOGS', 'DOCKER_TERMINAL'])
    for (const path of [`/logs/${taskId}`, `/terminal/${taskId}`]) {
        await page.goto(path)
        await expect(page.locator('.v-card-subtitle')).toContainText(taskId)
        await expect(page.getByRole('link', {name: taskId, exact: true})).toHaveCount(0)
    }
})

test('Registry deployments open the referenced service instead of an unfiltered list', async ({page}) => {
    await preparePage(page)
    await page.route('**/api/registry/image**', route => {
        const path = new URL(route.request().url()).pathname
        return route.fulfill({json: path.endsWith('/tags') ? {tags: ['1']}
            : path.endsWith('/details') ? {reference: '1', digest: 'sha256:fixture', layerCount: 1, platforms: []}
                : [{name: 'web', tags: null}]})
    })
    await page.goto('/registry-images?repository=web&tag=1')
    await page.getByRole('link', {name: services[0].name, exact: true}).click()
    await expect(page).toHaveURL(`/services?service=${services[0].id}`)
    await expect(page.getByText(services[0].name, {exact: true})).toBeVisible()
    await expect(page.getByText(services[1].name, {exact: true})).toHaveCount(0)
})

test('GitLab deployments link service and image independently without changing pipeline actions', async ({page}) => {
    await preparePage(page)
    await page.route('**/api/gitlab/project**', route => {
        const path = new URL(route.request().url()).pathname
        return route.fulfill({json: path.endsWith('/tags') ? [{name: 'release-1'}]
            : {items: [{id: 1, name: 'web', path_with_namespace: 'team/web', container_registry_image_prefix: 'web'}], totalItems: 1}})
    })
    await page.goto('/gitlab-projects')
    await page.getByRole('button', {name: 'Ver detalles', exact: true}).click()
    await expect(page.getByRole('link', {name: services[0].name, exact: true})).toHaveAttribute('href', `/services?service=${services[0].id}`)
    await expect(page.locator('.v-chip a[href="/registry-images?repository=web&tag=1"]')).toHaveCount(2)
    await expect(page.getByText('release-1', {exact: true})).toBeVisible()
    await page.getByRole('link', {name: services[0].name, exact: true}).click()
    await expect(page.getByText(services[0].name, {exact: true})).toBeVisible()
    await expect(page.getByText(services[1].name, {exact: true})).toHaveCount(0)
})
