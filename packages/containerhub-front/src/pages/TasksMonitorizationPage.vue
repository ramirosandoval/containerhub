<template>
    <Crud :entity="TaskMonitorizationCrud.instance">
        <template #item.date="{value}">{{ formatDateTime(value as string) }}</template>
        <template #item.taskId="{value}"><router-link v-if="value" :to="{name: 'task-inspect', params: {taskId: value}}" class="text-primary text-decoration-underline">{{ value }}</router-link><template v-else>—</template></template>
        <template #item.nodeName="{item}">
            <template v-for="monitoringTask in [taskMonitorization(item)]" :key="monitoringTask._id">
                <router-link v-if="monitoringTask.nodeId && hasPermission('DOCKER_NODES_FETCH')" :to="{name: 'nodes', query: {node: monitoringTask.nodeId}}" class="text-primary text-decoration-underline">{{ monitoringTask.nodeName || monitoringTask.nodeId }}</router-link><template v-else>{{ monitoringTask.nodeName || monitoringTask.nodeId || '—' }}</template>
            </template>
        </template>
        <template #item.serviceName="{item}">
            <template v-for="monitoringTask in [taskMonitorization(item)]" :key="monitoringTask._id">
                <router-link v-if="monitoringTask.serviceId" :to="{name: 'services', query: {service: monitoringTask.serviceId}}" class="text-primary text-decoration-underline">{{ monitoringTask.serviceName || monitoringTask.serviceId }}</router-link><template v-else>{{ monitoringTask.serviceName || '—' }}</template>
            </template>
        </template>
        <template #item.status="{value}">
            <v-chip :color="value === 'running' ? 'success' : 'error'" size="small" class="text-uppercase font-weight-bold">
                {{ value }}
            </v-chip>
        </template>
        <template #item.modifiedBy="{value}">
            {{ value ?? 'Unknown' }}
        </template>
    </Crud>
</template>

<script setup lang="ts">
import {Crud} from '@drax/crud-vue'
import {formatDateTime} from '@drax/common-front'
import {useAuth} from '@drax/identity-vue'
import {TaskMonitorizationCrud, type ITaskMonitorization} from '@/cruds/TaskMonitorizationCrud'
const {hasPermission} = useAuth()

function taskMonitorization(item: unknown): ITaskMonitorization {
    if (item && typeof item === 'object' && 'raw' in item) return taskMonitorization(item.raw)
    return item as ITaskMonitorization
}
</script>
