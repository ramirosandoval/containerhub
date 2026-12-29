import {expect, test} from '@playwright/test'

test('opens a published TCP service on the ContainerHub host in a new tab', async ({page}) => {
    const accessToken = [
        Buffer.from(JSON.stringify({alg: 'none'})).toString('base64url'),
        Buffer.from(JSON.stringify({exp: 4_102_444_800})).toString('base64url'),
        'service-links-test'
    ].join('.')
    await page.addInitScript(token => localStorage.setItem('AuthStore', JSON.stringify({
        accessToken: token, authUser: {username: 'service-links-test', role: {permissions: ['DOCKER_VIEW']}}
    })), accessToken)
    await page.route('**/api/**', route => route.abort())
    await page.route('**/api/docker/version', route => route.fulfill({json: {}}))
    const services = [
        {id: 'web', name: 'team_web', ports: [{hostPort: 5353, containerPort: 53, protocol: 'UDP'}, {hostPort: 8080, containerPort: 80, protocol: 'TCP'}]},
        {id: 'udp', name: 'team_udp', ports: [{hostPort: 5353, containerPort: 53, protocol: 'UDP'}]},
        {id: 'unpublished', name: 'team_unpublished', ports: [{hostPort: null, containerPort: 80, protocol: 'TCP'}]}
    ].map(service => ({...service, stack: 'team', createdAt: null, updatedAt: null,
        image: {name: 'web', nameWithTag: 'team/web:1', namespace: 'team', domain: null, fullname: 'team/web:1', tag: '1'}}))
    await page.route('**/graphql', route => route.fulfill({json: {data: route.request().postDataJSON().query.includes('paginateServices')
        ? {paginateServices: {items: services, total: services.length, page: 1, limit: 10}}
        : {fetchService: services}}}))
    await page.goto('/services')

    const link = page.getByRole('link', {name: 'team_web'})
    await expect(link).toHaveAttribute('href', 'http://127.0.0.1:8080/')
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', /noopener/)
    await expect(page.getByRole('link', {name: 'team_udp'})).toHaveCount(0)
    await expect(page.getByRole('link', {name: 'team_unpublished'})).toHaveCount(0)
    await page.context().route('http://127.0.0.1:8080/**', route => route.fulfill({body: 'Test service'}))
    const [newTab] = await Promise.all([page.context().waitForEvent('page'), link.click()])
    await expect(newTab).toHaveURL('http://127.0.0.1:8080/')
    expect(new URL(newTab.url()).port).toBe('8080')
    expect(new URL(newTab.url()).hostname).toBe(new URL(page.url()).hostname)
    await newTab.close()
})
