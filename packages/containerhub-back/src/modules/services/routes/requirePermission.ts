import type {FastifyRequest} from 'fastify'
import {UnauthorizedError} from '@drax/common-back'

export async function requirePermission(request: FastifyRequest, permission: string) {
    if (!(request as any).rbac) throw new UnauthorizedError()
    ;(request as any).rbac.assertPermission(permission)
}
