import {logger} from '../../../Logger.js'
import Docker from 'dockerode'
import {AuditServiceFactory} from '@drax/audit-back'
import {ITaskMonitorization} from '../models/TaskMonitorization.js'
import {TaskMonitorizationFactory} from '../factory/TaskMonitorizationFactory.js'
import {SettingsService} from '../../settings/services/SettingsService.js'

const docker = new Docker({socketPath: process.env.DOCKER_SOCKET_PATH ?? '/var/run/docker.sock'})
const taskLogger = logger.child({component: 'monitoring.tasks'})

class TaskMonitorizationsManager {
    private static instance: TaskMonitorizationsManager
    private memoryTaskMonitorizations: ITaskMonitorization[] = []
    private maxTaskMonitorizationsQuantity = 1000
    private checkInterval = 60000
    private started = false
    private timeoutId: NodeJS.Timeout | null = null

    private constructor() {}

    public static getInstance(): TaskMonitorizationsManager {
        if (!TaskMonitorizationsManager.instance) {
            TaskMonitorizationsManager.instance = new TaskMonitorizationsManager()
        }
        return TaskMonitorizationsManager.instance
    }

    public async start() {
        if (this.started) return
        this.started = true
        await this.loadTaskMonitorizationsFromDB()
        await this.checkTasks()
    }

    public stop() {
        this.started = false
        if (this.timeoutId) {
            clearTimeout(this.timeoutId)
            this.timeoutId = null
        }
    }

    private async loadTaskMonitorizationsFromDB() {
        try {
            const settings = await SettingsService.getSettings()
            this.maxTaskMonitorizationsQuantity = settings.maxMonitoredTasksQuantity
            this.checkInterval = settings.monitorizationTasksInterval * 1000

            const docs = await TaskMonitorizationFactory.getRepository().getRecent(this.maxTaskMonitorizationsQuantity)
            // Memory array is used to compare what's running vs what's removed
            // We'll keep the newest ones
            this.memoryTaskMonitorizations = docs

            await this.purgeTaskMonitorizationsThatSurpassMaxQuantity()
        } catch (error) {
            taskLogger.error({event: 'monitoring.tasks.load_failed', err: error}, 'Failed to load task monitorizations')
        }
    }

    private async checkTasks() {
        if (!this.started) return

        try {
            const settings = await SettingsService.getSettings()
            this.maxTaskMonitorizationsQuantity = settings.maxMonitoredTasksQuantity
            this.checkInterval = settings.monitorizationTasksInterval * 1000

            const runningDockerTasks = await docker.listTasks({filters: {'desired-state': ['running']}})
            const allNodes = await docker.listNodes()
            const allServices = await docker.listServices()
            
            await this.createTaskMonitorizationsFromRunningTasks(runningDockerTasks, allServices, allNodes)
            await this.createTaskMonitorizationsFromRemovedTasks(runningDockerTasks)
            await this.purgeTaskMonitorizationsThatSurpassMaxQuantity()
            taskLogger.debug({event: 'monitoring.tasks.sweep_completed', runningTasks: runningDockerTasks.length, trackedTasks: this.memoryTaskMonitorizations.length}, 'Task monitoring sweep completed')
        } catch (error) {
            taskLogger.error({event: 'monitoring.tasks.sweep_failed', err: error}, 'Task monitoring sweep failed')
        } finally {
            if (this.started) {
                this.timeoutId = setTimeout(() => this.checkTasks(), this.checkInterval)
            }
        }
    }

    private async createTaskMonitorizationsFromRemovedTasks(runningDockerTasks: any[]) {
        try {
            for (const taskMonitorization of this.memoryTaskMonitorizations) {
                if (taskMonitorization.status === 'removed') continue

                const dockerTaskIsRunning = runningDockerTasks.find((task) => task.ID === taskMonitorization.taskId)

                if (!dockerTaskIsRunning) {
                    const removedTaskMonitorizationExists = this.memoryTaskMonitorizations.find(
                        (existing) => existing.taskId === taskMonitorization.taskId && existing.status === 'removed'
                    )

                    if (!removedTaskMonitorizationExists) {
                        await this.saveTaskMonitorization({
                            ID: taskMonitorization.taskId,
                            NodeID: taskMonitorization.nodeId,
                            ServiceID: taskMonitorization.serviceId,
                            Status: {State: 'removed'}
                        }, taskMonitorization.serviceName, taskMonitorization.nodeName)
                    }
                }
            }
        } catch (error) {
            taskLogger.error({event: 'monitoring.tasks.removed_failed', err: error}, 'Failed to monitor removed tasks')
        }
    }

    private async createTaskMonitorizationsFromRunningTasks(runningTasks: any[], allServices: any[], allNodes: any[]) {
        try {
            for (const task of runningTasks) {
                if (task.Status.State !== 'running') continue
                
                const taskMonitorizationIsOnMemory = this.memoryTaskMonitorizations.find(
                    (taskMonitorization) => taskMonitorization.taskId === task.ID && taskMonitorization.status === 'running'
                )

                if (!taskMonitorizationIsOnMemory) {
                    const serviceName = allServices.find(s => s.ID === task.ServiceID)?.Spec?.Name ?? task.ServiceID
                    const nodeName = allNodes.find(n => n.ID === task.NodeID)?.Description?.Hostname ?? task.NodeID
                    await this.saveTaskMonitorization(task, serviceName, nodeName)
                }
            }
        } catch (error) {
            taskLogger.error({event: 'monitoring.tasks.running_failed', err: error}, 'Failed to monitor running tasks')
        }
    }

    private async saveTaskMonitorization(task: any, serviceName: string, nodeName: string) {
        try {
            const {ID: taskId, NodeID: nodeId, ServiceID: serviceId, Status: {State: taskState}} = task

            const modifiedBy = await this.modifiedByForService(serviceId)

            const docData: ITaskMonitorization = {
                date: new Date(),
                status: taskState,
                taskId,
                serviceId,
                serviceName,
                nodeId,
                nodeName,
                modifiedBy
            }

            const doc = await TaskMonitorizationFactory.getRepository().createDoc(docData)
            this.memoryTaskMonitorizations.unshift(doc)
        } catch (error) {
            taskLogger.error({event: 'monitoring.tasks.save_failed', taskId: task?.ID, serviceId: task?.ServiceID, err: error}, 'Failed to save task monitorization')
        }
    }

    private async modifiedByForService(serviceId: string): Promise<string | null> {
        // Buscar un log de auditoría reciente para el recurso `Service` con action UPDATE/RESTART/DELETE
        // dentro de los últimos 2 minutos, usando la API abstracta de Drax (soporta Mongo y SQLite).
        const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000)
        try {
            const recentAudits = await AuditServiceFactory.instance.find({
                limit: 1,
                orderBy: 'createdAt',
                order: 'desc',
                filters: [
                    {field: 'entity', operator: 'eq', value: 'Service'},
                    {field: 'resourceId', operator: 'eq', value: serviceId},
                    {field: 'action', operator: 'in', value: ['UPDATE', 'RESTART', 'DELETE']},
                    {field: 'createdAt', operator: 'gte', value: twoMinutesAgo.toISOString()}
                ]
            })
            const recentAudit = recentAudits[0]
            return recentAudit?.user?.username ?? null
        } catch (error) {
            taskLogger.warn({event: 'monitoring.tasks.audit_failed', serviceId, err: error}, 'Task audit attribution unavailable')
            return null
        }
    }

    private async purgeTaskMonitorizationsThatSurpassMaxQuantity() {
        try {
            if (this.memoryTaskMonitorizations.length > this.maxTaskMonitorizationsQuantity) {
                this.memoryTaskMonitorizations = this.memoryTaskMonitorizations.slice(0, this.maxTaskMonitorizationsQuantity)
            }
            await TaskMonitorizationFactory.getRepository().purgeOld(this.maxTaskMonitorizationsQuantity)
        } catch (error) {
            taskLogger.error({event: 'monitoring.tasks.prune_failed', err: error}, 'Failed to prune task monitorizations')
        }
    }
}

export const taskMonitorizationsManager = TaskMonitorizationsManager.getInstance()
