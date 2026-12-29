<template>
    <v-container fluid class="pa-4">
        <v-card>
            <v-card-title>{{ t('taskTerminal.title') }}</v-card-title>
            <v-card-subtitle><router-link v-if="hasPermission('DOCKER_VIEW')" :to="{name: 'task-inspect', params: {taskId}}" class="text-primary text-decoration-underline">{{ taskId }}</router-link><template v-else>{{ taskId }}</template></v-card-subtitle>
            <v-card-text>
                <v-alert v-if="error" type="error">
                    {{ error }}
                    <template v-if="shell" #append><v-btn variant="text" :disabled="connecting" @click="retry">{{ t('taskTerminal.retry') }}</v-btn></template>
                </v-alert>
                <v-progress-linear v-else-if="connecting" indeterminate/>
                <div ref="terminalElement" class="task-terminal"/>
            </v-card-text>
        </v-card>
    </v-container>
</template>

<script setup lang="ts">
import {onBeforeUnmount, onMounted, ref} from 'vue'
import {useI18n} from 'vue-i18n'
import {useAuth} from '@drax/identity-vue'
import {useRoute} from 'vue-router'
import {Terminal} from '@xterm/xterm'
import {FitAddon} from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import {restPost} from '@/rest'
import {consumeTerminalTicket, type TerminalShell} from '@/pages/services/terminalTickets'

const route = useRoute()
const {t} = useI18n()
const {hasPermission} = useAuth()
const taskId = String(route.params.taskId)
const terminalElement = ref<HTMLElement | null>(null)
const connecting = ref(false)
const error = ref('')
const terminal = new Terminal({convertEol: true, cursorBlink: true, scrollback: 2_000})
const fitAddon = new FitAddon()
let socket: WebSocket | undefined
let resizeObserver: ResizeObserver | undefined
let disposeInput: (() => void) | undefined
let shell: TerminalShell | undefined
let terminalOpened = false
let disposed = false
let selectionAnchor: number | undefined
let selectionCursor: number | undefined

terminal.loadAddon(fitAddon)
terminal.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return true
    const key = event.key.toLowerCase()
    if (event.ctrlKey && event.altKey && !event.shiftKey && key === 'c') {
        const selection = terminal.getSelection()
        if (selection) void navigator.clipboard?.writeText(selection).catch(() => undefined)
        return false
    }
    if (event.ctrlKey && event.altKey && !event.shiftKey && key === 'v') {
        void navigator.clipboard?.readText().then((text) => {
            if (text) terminal.input(text)
        }).catch(() => undefined)
        return false
    }
    if (event.ctrlKey && event.shiftKey && !event.altKey) {
        const movement = key === 'b' ? -1 : key === 'f' ? 1 : key === 'arrowleft' ? -1 : key === 'arrowright' ? 1 : 0
        if (movement) {
            const buffer = terminal.buffer.active
            selectionAnchor ??= (buffer.baseY + buffer.cursorY) * terminal.cols + buffer.cursorX
            selectionCursor = Math.max(0, Math.min(buffer.length * terminal.cols - 1, (selectionCursor ?? selectionAnchor) + movement))
            const first = Math.min(selectionAnchor, selectionCursor)
            terminal.select(first % terminal.cols, Math.floor(first / terminal.cols), Math.abs(selectionCursor - selectionAnchor) + 1)
            return false
        }
    }
    return true
})

function terminalSocketUrl(): string {
    const httpBaseUrl = new URL((import.meta.env.VITE_BACK_URL as string | undefined) ?? window.location.origin, window.location.origin)
    httpBaseUrl.protocol = httpBaseUrl.protocol === 'https:' ? 'wss:' : 'ws:'
    httpBaseUrl.pathname = `${httpBaseUrl.pathname.replace(/\/$/, '')}/api/docker/terminal`
    return httpBaseUrl.toString()
}

function sendResize(): void {
    if (socket?.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify({type: 'resize', columns: terminal.cols, rows: terminal.rows}))
}

function closeTerminal(): void {
    disposed = true
    disposeInput?.()
    resizeObserver?.disconnect()
    socket?.close()
    terminal.dispose()
}

function resetSelection(): void {
    selectionAnchor = undefined
    selectionCursor = undefined
}

function sendInput(input: Uint8Array): void {
    resetSelection()
    if (socket?.readyState === WebSocket.OPEN) socket.send(input)
}

function openTerminal(): void {
    if (terminalOpened) return
    terminalOpened = true
    terminal.open(terminalElement.value!)
    terminal.focus()
    fitAddon.fit()
    const textInput = terminal.onData((input) => sendInput(new TextEncoder().encode(input)))
    const binaryInput = terminal.onBinary((input) => sendInput(Uint8Array.from(input, (character) => character.charCodeAt(0))))
    disposeInput = () => { textInput.dispose(); binaryInput.dispose() }
    resizeObserver = new ResizeObserver(() => {
        fitAddon.fit()
        sendResize()
    })
    resizeObserver.observe(terminalElement.value!)
}

function connectTicket(ticket: string): void {
    if (disposed) return
    connecting.value = true
    error.value = ''
    const currentSocket = new WebSocket(terminalSocketUrl(), [`terminal.${ticket}`])
    currentSocket.binaryType = 'arraybuffer'
    socket = currentSocket
    currentSocket.addEventListener('open', () => {
        if (socket !== currentSocket || disposed) return
        openTerminal()
        sendResize()
    })
    currentSocket.addEventListener('message', (event) => {
        if (socket !== currentSocket || disposed) return
        if (typeof event.data === 'string') {
            try {
                const message = JSON.parse(event.data) as {type?: unknown}
                if (message.type === 'ready') connecting.value = false
                else throw new Error()
            } catch {
                error.value = t('taskTerminal.disconnected')
                currentSocket.close(1002)
            }
            return
        }
        terminal.write(new Uint8Array(event.data as ArrayBuffer))
    })
    currentSocket.addEventListener('close', (event) => {
        if (socket !== currentSocket) return
        socket = undefined
        connecting.value = false
        if (!disposed) error.value = event.reason ? `${t('taskTerminal.disconnected')} ${event.reason}` : t('taskTerminal.disconnected')
    })
    currentSocket.addEventListener('error', () => {
        if (socket !== currentSocket) return
        error.value = t('taskTerminal.disconnected')
    })
}

function connect(): void {
    const session = consumeTerminalTicket(taskId)
    if (!session) {
        error.value = t('taskTerminal.unavailable')
        return
    }
    shell = session.shell
    connectTicket(session.ticket)
}

async function retry(): Promise<void> {
    if (!shell || connecting.value) return
    socket?.close()
    socket = undefined
    connecting.value = true
    error.value = ''
    try {
        const session = await restPost<{ticket: string}>(`/api/docker/task/${taskId}/terminal-sessions`, {shell})
        if (disposed) return
        connectTicket(session.ticket)
    } catch (requestError) {
        if (disposed) return
        connecting.value = false
        error.value = requestError instanceof Error ? requestError.message : t('taskTerminal.unavailable')
    }
}

onMounted(connect)
onBeforeUnmount(closeTerminal)
</script>

<style scoped>
.task-terminal {background: #000; min-height: 70vh; padding: 8px}
</style>
