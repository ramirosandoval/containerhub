<template>
    <v-container fluid>
        <v-card :class="ServiceCrud.instance.cardClass" :density="ServiceCrud.instance.cardDensity">
        <v-toolbar :class="ServiceCrud.instance.toolbarClass" :density="ServiceCrud.instance.toolbarDensity">
            <v-toolbar-title>{{ t('services.title') }}</v-toolbar-title>
            <v-spacer/>
            <crud-filter-button v-if="ServiceCrud.instance.dynamicFiltersEnable" :entity="ServiceCrud.instance"/>
            <crud-columns-button v-if="ServiceCrud.instance.isColumnSelectable" :entity="ServiceCrud.instance"/>
            <crud-saved-queries-button v-if="ServiceCrud.instance.isSavedQueriesEnabled" :entity="ServiceCrud.instance" />
            <crud-refresh-button v-if="ServiceCrud.instance.isRefreshable !== false" @click="doPaginate"/>
        </v-toolbar>
        <v-card-text>
            <v-alert v-if="paginationError" class="mb-4" type="error" variant="tonal">{{ paginationError }}</v-alert>
            <v-alert v-if="restartResults.length" class="mb-4" closable type="info" variant="tonal" @click:close="restartResults = []">
                <div class="font-weight-bold mb-2">{{ t('services.restartResults') }}</div>
                <div v-for="result in restartResults" :key="result.serviceId" class="d-flex align-center ga-2 mb-1">
                    <v-icon :color="result.success ? (result.warnings.length ? 'warning' : 'success') : 'error'" :icon="result.success ? 'mdi-check-circle' : 'mdi-alert-circle'"/>
                    <strong>{{ result.serviceName }}</strong>
                    <span>{{ restartResultText(result) }}</span>
                </div>
            </v-alert>
            <v-alert v-if="removeResults.length" class="mb-4" closable type="info" variant="tonal" @click:close="removeResults = []">
                <div class="font-weight-bold mb-2">{{ t('services.removeResults') }}</div>
                <div v-for="result in removeResults" :key="result.serviceId" class="d-flex align-center ga-2 mb-1">
                    <v-icon :color="result.success ? 'success' : 'error'" :icon="result.success ? 'mdi-check-circle' : 'mdi-alert-circle'"/>
                    <strong>{{ result.serviceName }}</strong>
                    <span>{{ result.success ? t('services.removeSucceeded') : result.error ?? t('services.removeFailed') }}</span>
                </div>
            </v-alert>
            <crud-search v-if="ServiceCrud.instance.searchEnable" v-model="search"/>
            <v-card v-if="isDynamicFiltersEnable" id="crud-list-table-default-filters" class="crud-list-table__default-filters mt-4" variant="flat">
                <auto-crud-filters v-if="ServiceCrud.instance.filtersEnable" v-model="filters" :entity="ServiceCrud.instance" @apply-filter="applyFilters" @clear-filter="clearFilters"/>
            </v-card>
        </v-card-text>
        <v-card-actions v-if="selected.length" class="flex-wrap ga-2 px-4 pb-4 pt-0">
            <v-spacer/>
            <v-btn
                v-if="authStore.hasPermission('DOCKER_RESTART')"
                :loading="restarting"
                :disabled="busy"
                prepend-icon="mdi-restart"
                size="small"
                variant="text"
                @click="restartDialog = true"
            >{{ t('services.restartSelected') }} ({{ selected.length }})</v-btn>
            <v-btn
                v-if="authStore.hasPermission('DOCKER_REMOVE')"
                :loading="removing"
                :disabled="busy"
                color="error"
                prepend-icon="mdi-delete"
                size="small"
                variant="flat"
                @click="removeDialog = true"
            >{{ t('services.removeSelected') }} ({{ selected.length }})</v-btn>
        </v-card-actions>
        <v-divider/>
        <v-data-table-server
            v-model:items-per-page="itemsPerPage"
            v-model:page="page"
            v-model="selectedIds"
            v-model:sort-by="sortBy"
            v-model:expanded="expanded"
            :headers="filteredHeaders"
            :header-props="ServiceCrud.instance.headerProps"
            :items="items"
            :items-length="totalItems"
            :loading="loading"
            :density="ServiceCrud.instance.tableDensity"
            :striped="ServiceCrud.instance.tableStriped"
            :search="search"
            :items-per-page-options="[5, 10, 20, 50]"
            item-value="id"
            :item-selectable="() => !selectionLocked"
            show-expand
            :show-select="authStore.hasPermission('DOCKER_RESTART') || authStore.hasPermission('DOCKER_REMOVE')"
            @update:options="doPaginate"
        >
            <template #header.data-table-select="{selectAll}">
                <v-checkbox-btn
                    :model-value="selected.length > 0 && selected.length === items.length"
                    :indeterminate="selected.length > 0 && selected.length < items.length"
                    :disabled="selectionLocked || !items.length"
                    :aria-label="vuetifyTranslate('$vuetify.dataTable.ariaLabel.selectAll')"
                    @update:model-value="selectAll"
                />
            </template>
            <template #bottom>
                <v-data-table-footer :class="ServiceCrud.instance.footerClass" :items-per-page-options="[5, 10, 20, 50]"/>
            </template>
            <template #item.data-table-expand="{item, internalItem, isExpanded, toggleExpand}">
                <v-btn :icon="isExpanded(internalItem) ? 'mdi-chevron-up' : 'mdi-chevron-down'" size="small" variant="text" @click.stop="toggleTasks(item, internalItem, isExpanded, toggleExpand)"/>
            </template>
            <template #item.name="{item}">
                <template v-for="url in [serviceUrl(service(item))]" :key="url ?? 'no-url'">
                    <v-chip :href="url ?? undefined" :title="service(item)?.name" target="_blank" rel="noopener noreferrer" class="service-chip service-chip--name" color="primary" label size="small" variant="outlined"><span class="text-truncate">{{ service(item)?.name }}</span></v-chip>
                </template>
            </template>
            <template #item.stack="{value}">
                <v-chip v-if="value" :to="{name: 'stacks', query: {stack: value}}" :title="value" class="service-chip" color="primary" label size="small" variant="outlined"><span class="text-truncate">{{ value }}</span></v-chip>
            </template>
            <template #item.image.nameWithTag="{item}">
                <v-tooltip v-if="service(item)?.image?.fullname" location="bottom">
                    <template #activator="{props}"><v-chip v-bind="props" class="service-chip" color="primary" label link size="small" variant="outlined" @click.stop="service(item) && openRegistry(service(item)!)"><span class="text-truncate">{{ service(item)?.image.nameWithTag }}</span></v-chip></template>
                    {{ service(item)?.image.fullname }}
                </v-tooltip>
            </template>
            <template #item.ports="{item}">
                <div v-if="service(item)?.ports.length" class="service-ports">
                    <v-chip v-for="(port, index) in service(item)?.ports" :key="index" class="service-port" color="primary" size="small" variant="outlined">
                        <span class="service-port__published">{{ port.hostPort }}</span><span class="service-port__separator">:</span><span class="service-port__target">{{ port.containerPort }}</span>
                    </v-chip>
                </div>
                <span v-else class="text-medium-emphasis">—</span>
            </template>
            <template #item.createdAt="{value}">{{ format(value) }}</template>
            <template #item.updatedAt="{value}">{{ format(value) }}</template>
            <template #expanded-row="{columns, item}">
                <tr>
                    <td :colspan="columns.length" class="pa-0">
                        <ServiceTasksPanel
                            :tasks="tasks[service(item)?.id ?? '']"
                            :loading="Boolean(taskLoading[service(item)?.id ?? ''])"
                            :node-names="nodeNames"
                            :allow-logs="authStore.hasPermission('DOCKER_LOGS')"
                            :allow-terminal="authStore.hasPermission('DOCKER_TERMINAL')"
                            @reload="service(item) && reloadTasks(service(item)!)"
                            @logs="task => openLogs(task, service(item)!)"
                            @inspect="openInspect"
                            @statistics="openStatistics"
                            @terminal="(task, shell) => openTerminal(task, shell)"
                        />
                    </td>
                </tr>
            </template>
        </v-data-table-server>
        <v-dialog v-model="restartDialog" max-width="520" persistent>
            <v-card>
                <v-card-title>{{ t('services.restartSelected') }}</v-card-title>
                <v-card-text>
                    <p>{{ t('services.restartSelectedConfirmation', {count: selected.length}) }}</p>
                    <v-chip v-for="selectedService in selected" :key="selectedService.id" class="mr-2 mt-2" label>{{ selectedService.name }}</v-chip>
                </v-card-text>
                <v-card-actions>
                    <v-spacer/>
                    <v-btn :disabled="restarting" @click="restartDialog = false">{{ t('services.cancel') }}</v-btn>
                    <v-btn :loading="restarting" :disabled="busy || !selected.length" color="primary" @click="restartSelected">{{ t('services.restart') }}</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
        <v-dialog v-model="removeDialog" max-width="520" persistent>
            <v-card>
                <v-card-title>{{ t('services.removeSelected') }}</v-card-title>
                <v-card-text>
                    <p>{{ t('services.removeSelectedConfirmation', {count: selected.length}) }}</p>
                    <p class="font-weight-bold text-error">{{ t('services.removeIrreversible') }}</p>
                    <v-chip v-for="selectedService in selected" :key="selectedService.id" class="mr-2 mt-2" label>{{ selectedService.name }}</v-chip>
                </v-card-text>
                <v-card-actions>
                    <v-spacer/>
                    <v-btn :disabled="removing" @click="removeDialog = false">{{ t('services.cancel') }}</v-btn>
                    <v-btn :loading="removing" :disabled="busy || !selected.length" color="error" @click="removeSelected">{{ t('services.remove') }}</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
        </v-card>
    </v-container>
</template>

<script setup lang="ts">
import {CrudRefreshButton, CrudSearch, useCrud, useCrudStore, CrudSavedQueriesButton} from '@drax/crud-vue'
import CrudFilterButton from '@drax/crud-vue/src/components/buttons/CrudFilterButton.vue'
import CrudColumnsButton from '@drax/crud-vue/src/components/buttons/CrudColumnsButton.vue'
import {useCrudColumns} from '@drax/crud-vue/src/composables/UseCrudColumns'
import {formatDateTime} from '@drax/common-front'
import {computed, onBeforeUnmount, onMounted, ref, watch} from 'vue'
import {useI18n} from 'vue-i18n'
import {useLocale} from 'vuetify'
import {useRoute, useRouter} from 'vue-router'
import {useAuthStore} from '@drax/identity-vue'
import type {IDraxFieldFilter} from '@drax/crud-share'
import AutoCrudFilters from '@/components/AutoCrudFilters.vue'
import {ServiceCrud, type Service} from '@/cruds/ServiceCrud'
import {paginateServiceList} from '@/services/serviceGraphql'
import {expandRangeFilters} from '@drax/crud-vue/src/helpers/CrudRangeFilters'
import {restGet, restPost} from '@/rest'
import {serviceRegistryTarget} from '@/images/registryImageReference'
import {rememberTerminalTicket} from './terminalTickets'
import {toServiceTask, type ServiceTask} from './taskContract'
import ServiceTasksPanel from './ServiceTasksPanel.vue'

type Node = {id?: string; hostname?: string}
type ServiceRestartResult = {serviceId: string; success: boolean; warnings: string[]; error?: string}
type ServiceRestartViewResult = ServiceRestartResult & {serviceName: string}
type ServiceRemoveResult = {serviceId: string; success: boolean; error?: string}
type ServiceRemoveViewResult = ServiceRemoveResult & {serviceName: string}

const {t} = useI18n()
const {t: vuetifyTranslate} = useLocale()
const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const {prepareFilters, filters, paginationError, items, itemsPerPage, loading, page, search, sortBy, totalItems, isDynamicFiltersEnable} = useCrud(ServiceCrud.instance)
const {filteredHeaders} = useCrudColumns(ServiceCrud.instance)
const expanded = ref<string[]>([])
const tasks = ref<Record<string, ServiceTask[]>>({})
const taskLoading = ref<Record<string, boolean>>({})
const nodeNames = ref<Record<string, string>>({})
const selectedIds = ref<string[]>([])
const selected = computed(() => (items.value as unknown[]).map(service).filter((currentService): currentService is Service =>
    currentService !== null && selectedIds.value.includes(currentService.id)))
const restartDialog = ref(false)
const restarting = ref(false)
const restartResults = ref<ServiceRestartViewResult[]>([])
const removeDialog = ref(false)
const removing = ref(false)
const removeResults = ref<ServiceRemoveViewResult[]>([])
const busy = computed(() => loading.value || restarting.value || removing.value)
const selectionLocked = computed(() => busy.value || restartDialog.value || removeDialog.value)
const crudStore = useCrudStore(ServiceCrud.instance.name)
let paginationRequest = 0
let pageActive = true
crudStore.$patch({search: '', dynamicFilters: []})
prepareFilters()
const hasInitialFilters = applyInitialFilter('stack', route.query.stack) || applyInitialFilter('image', route.query.image)
const hasServiceReference = typeof route.query.service === 'string' && Boolean(route.query.service)
if (hasServiceReference) {
    crudStore.dynamicFilters.push({name: 'id', label: 'id', type: 'string', operator: 'eq', value: route.query.service})
    crudStore.dynamicFiltersEnable = true
}
onMounted(async () => {
    await ServiceCrud.instance.loadFilterOptions()
    if (hasInitialFilters || hasServiceReference) await applyFilters()
})

onBeforeUnmount(() => {
    pageActive = false
    paginationRequest++
    loading.value = false
})

async function doPaginate(): Promise<void> {
    if (!pageActive) return
    const request = ++paginationRequest
    loading.value = true
    paginationError.value = ''
    try {
        const servicesPage = await paginateServiceList({
            page: page.value, limit: itemsPerPage.value, search: search.value,
            orderBy: sortBy.value[0]?.key, order: sortBy.value[0]?.order,
            filters: expandRangeFilters([...filters.value, ...crudStore.dynamicFilters])
        })
        if (request !== paginationRequest) return
        crudStore.$patch({items: servicesPage.items, totalItems: servicesPage.total})
    } catch (error) {
        if (request !== paginationRequest) return
        crudStore.$patch({items: [], totalItems: 0})
        paginationError.value = error instanceof Error ? error.message : String(error)
        console.error('Error paginating', error)
    } finally {
        if (request === paginationRequest) loading.value = false
    }
}

async function applyFilters(): Promise<void> {
    page.value = 1
    await doPaginate()
}

async function clearFilters(): Promise<void> {
    prepareFilters()
    search.value = ''
    await applyFilters()
}

watch([page, itemsPerPage, search, sortBy, filters, () => crudStore.dynamicFilters], () => {
    selectedIds.value = []
    expanded.value = []
}, {deep: true, flush: 'sync'})

watch(() => JSON.stringify(selected.value.map(({id}) => id)), () => {
    if (restarting.value || removing.value) return
    restartDialog.value = false
    removeDialog.value = false
}, {flush: 'sync'})

watch(items, (currentItems) => {
    const currentIds = new Set((currentItems as unknown[]).map(service).flatMap(currentService => currentService ? [currentService.id] : []))
    selectedIds.value = selectedIds.value.filter(id => currentIds.has(id))
    expanded.value = expanded.value.filter(id => currentIds.has(id))
    const hasActiveFilter = Boolean(search.value.trim())
        || filters.value.some(({operator, value}: any) => operator === 'range'
            ? Boolean(value?.from || value?.to)
            : value !== null && value !== undefined && value !== '')
        || crudStore.dynamicFilters.some(({name, operator, value}: any) => Boolean(name)
            && (operator === 'empty' || (value !== null && value !== undefined && value !== '')))
    if (currentItems.length !== 1 || !hasActiveFilter) return

    const onlyService = service(currentItems[0])
    if (!onlyService) return
    expanded.value = [onlyService.id]
    if (!tasks.value[onlyService.id] && !taskLoading.value[onlyService.id]) {
        void reloadTasks(onlyService).catch(error => console.error('Error loading service tasks', error))
    }
})

function applyInitialFilter(field: string, value: unknown): boolean {
    if (typeof value !== 'string') return false
    const filter = filters.value.find((candidate: IDraxFieldFilter) => candidate.field === field)
    if (!filter) return false
    filter.value = value
    return true
}

async function toggleTasks(item: unknown, internalItem: unknown, isExpanded: (item: any) => boolean, toggleExpand: (item: any) => void): Promise<void> {
    const expandedService = service(item)
    const willExpand = !isExpanded(internalItem)
    toggleExpand(internalItem)
    if (willExpand && expandedService && !tasks.value[expandedService.id] && !taskLoading.value[expandedService.id]) await reloadTasks(expandedService)
}

async function reloadTasks(currentService: Service): Promise<void> {
    taskLoading.value[currentService.id] = true
    try {
        const responseTasks = await restGet<unknown[]>(`/api/docker/tasks/${currentService.id}`)
        tasks.value[currentService.id] = responseTasks.map(toServiceTask).filter((task): task is ServiceTask => Boolean(task))
        await loadNodeNames()
    } finally {
        taskLoading.value[currentService.id] = false
    }
}

async function loadNodeNames(): Promise<void> {
    if (Object.keys(nodeNames.value).length) return
    try {
        const nodes = await restGet<Node[]>('/api/docker/nodes')
        nodeNames.value = Object.fromEntries(nodes.flatMap((node) => node.id && node.hostname ? [[node.id, node.hostname]] : []))
    } catch {
        // Users with service access can still inspect task data without the separate node-read permission.
    }
}

function service(item: unknown): Service | null {
    if (item && typeof item === 'object' && 'raw' in item) return service(item.raw)
    if (!item || typeof item !== 'object' || !('id' in item) || !('name' in item)) return null
    return item as Service
}

function serviceUrl(currentService: Service | null): string | null {
    if (!currentService) return null
    const port = currentService.ports.find(({hostPort, protocol}) => protocol.toUpperCase() === 'TCP'
        && hostPort !== null && Number.isInteger(hostPort) && hostPort > 0 && hostPort <= 65535)
    if (!port) return null
    const url = new URL(window.location.origin)
    url.port = String(port.hostPort)
    return url.href
}

function format(value: unknown): string {
    return typeof value === 'string' ? formatDateTime(value) : '—'
}

async function openRegistry(currentService: Service): Promise<void> {
    const target = serviceRegistryTarget(currentService.image)
    await router.push({name: 'registry-images', query: {repository: target.repository, tag: target.tag ?? undefined}})
}

function openLogs(task: ServiceTask, currentService: Service): void {
    const logsUrl = router.resolve({name: 'task-logs', params: {taskId: task.id}, query: {service: currentService.name, serviceId: currentService.id}}).href
    window.open(logsUrl, '_blank', 'noopener')
}

function openInspect(task: ServiceTask): void {
    const inspectUrl = router.resolve({name: 'task-inspect', params: {taskId: task.id}}).href
    window.open(inspectUrl, '_blank', 'noopener')
}

function openStatistics(task: ServiceTask): void {
    const statisticsUrl = router.resolve({name: 'task-statistics', params: {taskId: task.id}}).href
    window.open(statisticsUrl, '_blank', 'noopener')
}

async function openTerminal(task: ServiceTask, shell: 'sh' | 'bash'): Promise<void> {
    const session = await restPost<{ticket: string}>(`/api/docker/task/${task.id}/terminal-sessions`, {shell})
    rememberTerminalTicket(task.id, session.ticket, shell)
    await router.push({name: 'task-terminal', params: {taskId: task.id}})
}

async function restartSelected(): Promise<void> {
    if (busy.value || !restartDialog.value || !authStore.hasPermission('DOCKER_RESTART') || !selected.value.length) return
    restarting.value = true
    const selectedServices = [...selected.value]
    try {
        const results = await restPost<ServiceRestartResult[]>('/api/docker/service/restart', {serviceIds: selectedServices.map(({id}) => id)})
        restartResults.value = results.map((result) => ({...result, serviceName: selectedServices.find(({id}) => id === result.serviceId)?.name ?? result.serviceId}))
    } catch (error) {
        const message = error instanceof Error ? error.message : t('services.restartFailed')
        restartResults.value = selectedServices.map(({id, name}) => ({serviceId: id, serviceName: name, success: false, warnings: [], error: message}))
    } finally {
        restartDialog.value = false
        selectedIds.value = []
        await doPaginate()
        restarting.value = false
    }
}

function restartResultText(result: ServiceRestartViewResult): string {
    if (!result.success) return result.error ?? t('services.restartFailed')
    return result.warnings.length ? result.warnings.join(', ') : t('services.restartSucceeded')
}

async function removeSelected(): Promise<void> {
    if (busy.value || !removeDialog.value || !authStore.hasPermission('DOCKER_REMOVE') || !selected.value.length) return
    removing.value = true
    const selectedServices = [...selected.value]
    try {
        const results = await restPost<ServiceRemoveResult[]>('/api/docker/service/remove', {serviceIds: selectedServices.map(({id}) => id)})
        removeResults.value = results.map((result) => ({...result, serviceName: selectedServices.find(({id}) => id === result.serviceId)?.name ?? result.serviceId}))
    } catch (error) {
        const message = error instanceof Error ? error.message : t('services.removeFailed')
        removeResults.value = selectedServices.map(({id, name}) => ({serviceId: id, serviceName: name, success: false, error: message}))
    } finally {
        removeDialog.value = false
        selectedIds.value = []
        await doPaginate()
        removing.value = false
    }
}
</script>

<style scoped>
.service-ports {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    width: max-content;
    min-width: 128px;
    max-width: 240px;
    padding-block: 8px;
}

.service-chip,
.service-port {
    height: 24px;
    padding-inline: 10px;
    border-color: rgba(var(--v-theme-primary), 0.22);
    background-color: rgba(var(--v-theme-primary), 0.06);
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0;
}

.service-chip {
    max-width: 360px;
    margin-block: 6px;
    text-decoration: none;
}

.service-chip :deep(.v-chip__content) {
    min-width: 0;
}

.service-chip--name {
    font-weight: 600;
}

.service-port__published {
    font-weight: 600;
}

.service-port__separator {
    margin-inline: 3px;
    color: rgba(var(--v-theme-on-surface), 0.38);
}

.service-port__target {
    color: rgba(var(--v-theme-on-surface), 0.7);
}
</style>
