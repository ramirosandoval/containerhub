import pino from 'pino'
import type {LoggerOptions} from 'pino'
import pretty from 'pino-pretty'
import type {FastifyInstance, FastifyRequest} from 'fastify'

const format = process.env.CONTAINERHUB_LOG_FORMAT ?? 'pretty'
if (!['pretty', 'json'].includes(format)) throw new Error('CONTAINERHUB_LOG_FORMAT must be pretty or json')

export const loggerOptions: LoggerOptions = {
    level: process.env.CONTAINERHUB_LOG_LEVEL ?? 'info',
    base: {component: 'backend'},
    serializers: {
        // Provider/validation error messages, stacks and causes can contain submitted secrets.
        err: (error) => ({
            type: typeof error?.name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name) ? error.name : 'Error',
            code: typeof error?.code === 'string' && /^(E[A-Z_]+|FST_ERR_[A-Z_]+)$/.test(error.code) ? error.code : undefined,
            statusCode: Number.isInteger(error?.statusCode) ? error?.statusCode : undefined,
            setting: typeof error?.message === 'string' ? error.message.match(/^((?:CONTAINERHUB|DRAX|TERMINAL|NODE|DOCKER)_[A-Z_]+) (?:must|is required|does not)/)?.[1] : undefined
        }),
        req: (request) => ({method: request.method, route: request.routeOptions?.url ?? 'unmatched'}),
        res: (reply) => ({statusCode: reply.statusCode})
    },
    redact: [
        'password', 'token', 'secret', 'authorization', 'apiKey', 'headers', 'body',
        'variables', 'env', 'inspect', 'command', 'args', 'fileContent',
        '*.password', '*.token', '*.secret', '*.authorization', '*.apiKey',
        'req.headers', 'req.body', 'req.query', 'req.params', 'res.headers'
    ]
}

export const logger = pino(loggerOptions, format === 'pretty'
    ? pretty({sync: true, singleLine: true, colorize: !('NO_COLOR' in process.env), translateTime: 'SYS:standard', ignore: 'pid,hostname'})
    : process.stdout)

export function configureHttpLogging(server: FastifyInstance): void {
    const requestErrors = new WeakMap<FastifyRequest, Error>()
    server.addHook('onError', async (request, _reply, error) => { requestErrors.set(request, error) })
    server.addHook('onResponse', async (request, reply) => {
        const route = request.routeOptions.url ?? 'unmatched'
        const err = requestErrors.get(request)
        requestErrors.delete(request)
        const context = {
            event: 'http.completed', method: request.method, route, statusCode: reply.statusCode,
            durationMs: Math.round(reply.elapsedTime), err
        }
        // Successful reads/GraphQL polling belong in DEBUG, not the operational INFO stream.
        const level = reply.statusCode >= 500 ? 'error' : reply.statusCode >= 400 ? 'warn'
            : ['GET', 'HEAD', 'OPTIONS'].includes(request.method) || route === '/graphql' ? 'debug' : 'info'
        request.log[level](context, 'HTTP request completed')
    })
}
