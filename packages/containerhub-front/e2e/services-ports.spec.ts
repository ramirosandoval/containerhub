import {expect, test} from '@playwright/test'

const manyPorts = Array.from({length: 12}, (_, index) => ({hostPort: 30000 + index, containerPort: 10000 + index, protocol: 'tcp'}))
const services = [
    {id: 'many-ports', name: 'team_many_ports', ports: manyPorts},
    {id: 'single-port', name: 'team_single_port', ports: [{hostPort: 8080, containerPort: 80, protocol: 'tcp'}]},
    {id: 'no-ports', name: 'team_no_ports', ports: []}
].map(service => ({
    ...service, stack: 'team', createdAt: null, updatedAt: null,
    image: {name: 'api', nameWithTag: 'team/api:2', namespace: 'team', domain: null, fullname: 'team/api:2', tag: '2'}
}))

for (const viewport of [{width: 1440, height: 900}, {width: 390, height: 844}]) {
    for (const theme of ['light', 'dark']) {
        test(`service ports wrap without clipping at ${viewport.width}px in ${theme} theme`, async ({page}, testInfo) => {
            await page.setViewportSize(viewport)
            const token = [
                Buffer.from(JSON.stringify({alg: 'none'})).toString('base64url'),
                Buffer.from(JSON.stringify({exp: 4_102_444_800})).toString('base64url'),
                'ports-test'
            ].join('.')
            await page.addInitScript(accessToken => localStorage.setItem('AuthStore', JSON.stringify({
                accessToken, authUser: {username: 'ports-test', role: {permissions: ['DOCKER_VIEW']}}
            })), token)
            await page.route('**/api/**', route => route.abort())
            await page.route('**/api/docker/version', route => route.fulfill({json: {}}))
            await page.route('**/graphql', route => route.fulfill({json: {data: route.request().postDataJSON().query.includes('paginateServices')
                ? {paginateServices: {items: services, total: services.length, page: 1, limit: 10}}
                : {fetchService: services}}}))
            await page.goto('/services')
            await expect(page.getByRole('columnheader', {name: 'Puertos', exact: true})).toBeVisible()
            if (theme === 'light') await page.getByRole('button', {name: 'Cambiar tema'}).click()
            await expect(page.locator('.v-application')).toHaveClass(new RegExp(`v-theme--${theme}`))

            const serviceRows = page.locator('main tbody > tr')
            const manyPortsRow = serviceRows.filter({hasText: 'team_many_ports'})
            await expect(manyPortsRow).toBeVisible()
            await expect(manyPortsRow.locator('.service-chip')).toHaveText(['team_many_ports', 'team', 'team/api:2'])
            const chipStyles = await manyPortsRow.locator('.service-chip, .service-port').evaluateAll(chips => chips.map(chip => {
                const style = getComputedStyle(chip)
                return {height: style.height, borderRadius: style.borderRadius, borderColor: style.borderColor, backgroundColor: style.backgroundColor, fontFamily: style.fontFamily}
            }))
            await expect(manyPortsRow.locator('.service-chip.v-chip--label')).toHaveCount(3)
            for (const chipStyle of chipStyles.slice(0, 3)) {
                expect({...chipStyle, borderRadius: chipStyles[3].borderRadius}).toEqual(chipStyles[3])
                expect(chipStyle.borderRadius).not.toBe(chipStyles[3].borderRadius)
            }
            expect(chipStyles[0].borderRadius).toBe(chipStyles[1].borderRadius)
            expect(chipStyles[1].borderRadius).toBe(chipStyles[2].borderRadius)
            const portList = manyPortsRow.locator('.service-ports')
            await expect(portList.locator('.v-chip')).toHaveText(manyPorts.map(port => `${port.hostPort}:${port.containerPort}`))
            await expect(serviceRows.filter({hasText: 'team_single_port'}).locator('.service-ports .v-chip')).toHaveText('8080:80')
            const portsColumnIndex = await page.getByRole('columnheader', {name: 'Puertos', exact: true}).evaluate(header => (header as HTMLTableCellElement).cellIndex)
            await expect(serviceRows.filter({hasText: 'team_no_ports'}).locator('td').nth(portsColumnIndex)).toHaveText('—')
            await portList.scrollIntoViewIfNeeded()

            const layout = await portList.evaluate(list => {
                const listBounds = list.getBoundingClientRect()
                const chipBounds = [...list.querySelectorAll('.v-chip')].map(chip => chip.getBoundingClientRect())
                return {
                    width: listBounds.width,
                    lineCount: new Set(chipBounds.map(bounds => Math.round(bounds.top))).size,
                    fits: chipBounds.every(bounds => bounds.left >= listBounds.left - 1 && bounds.right <= listBounds.right + 1),
                    pageOverflows: document.documentElement.scrollWidth > window.innerWidth
                }
            })
            expect(layout.width).toBeLessThanOrEqual(240)
            expect(layout.lineCount).toBeGreaterThan(1)
            expect(layout.fits).toBe(true)
            expect(layout.pageOverflows).toBe(false)
            await page.screenshot({path: testInfo.outputPath(`ports-${viewport.width}-${theme}.png`)})
        })
    }
}
