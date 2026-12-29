<template>
    <Crud :entity="GhostContainersCrud.instance">
        <template #item.Created="{value}">{{ formatCreated(value) }}</template>
        <template #item.Image="{value}">
            <template v-for="target in [ghostImageTarget(value)]" :key="value">
                <router-link v-if="target" :to="{name: 'registry-images', query: {repository: target.repository, tag: target.tag ?? undefined}}" class="text-primary text-decoration-underline">{{ value }}</router-link><template v-else>{{ value }}</template>
            </template>
        </template>
        <template #item.NodeID="{value}">
            <router-link v-if="typeof value === 'string' && value && hasPermission('DOCKER_NODES_FETCH')" :to="{name: 'nodes', query: {node: value}}" class="text-primary text-decoration-underline">{{ value }}</router-link>
            <span v-else>{{ value || '—' }}</span>
        </template>
    </Crud>
</template>

<script setup lang="ts">
import {Crud} from '@drax/crud-vue'
import {useAuth} from '@drax/identity-vue'
import {GhostContainersCrud} from '@/cruds/GhostContainersCrud'
import {inspectionRegistryTarget} from '@/images/registryImageReference'

const {hasPermission} = useAuth()

function ghostImageTarget(value: unknown) {
    return typeof value === 'string' && !/^(sha256:)?[a-f0-9]{64}$/i.test(value) ? inspectionRegistryTarget(value) : null
}

function formatCreated(created: unknown): string {
    return typeof created === 'number' ? new Date(created * 1000).toLocaleString() : '—'
}
</script>
