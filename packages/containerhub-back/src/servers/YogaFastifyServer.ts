import Fastify, {type FastifyInstance} from 'fastify'
import {createSchema, createYoga} from 'graphql-yoga'
import {configureHttpLogging, logger} from '../Logger.js'

export default class YogaFastifyServer {
    fastify: ReturnType<typeof Fastify>
    private yoga: any

    constructor(typeDefs: any, resolvers: any) {
        this.fastify = Fastify({loggerInstance: logger, disableRequestLogging: true})
        configureHttpLogging(this.fastify)
        // IMPORTANT: Fastify's JSON Schema validator is intentionally disabled because
        // graphql-yoga handles its own request parsing and all REST route handlers validate
        // inputs via Zod. Any route that declares a schema.body or schema.querystring uses
        // it for Swagger documentation only — never for runtime validation.
        // When adding new routes, always validate inputs explicitly in the handler.
        this.fastify.setValidatorCompiler(() => () => true)
        this.yoga = createYoga({
            schema: createSchema({typeDefs, resolvers}),
            graphqlEndpoint: '/graphql',
            landingPage: true,
            logging: {
                // Yoga DEBUG includes variables; the safe HTTP summary already covers reads.
                debug: () => undefined,
                info: () => undefined,
                warn: (...events: unknown[]) => logger.warn({event: 'graphql.warning', err: events.find(event => event instanceof Error)}, 'GraphQL warning'),
                error: (...events: unknown[]) => logger.error({event: 'graphql.failed', err: events.find(event => event instanceof Error)}, 'GraphQL execution failed')
            }
        })
        this.fastify.route({
            url: this.yoga.graphqlEndpoint,
            method: ['GET', 'POST', 'OPTIONS'],
            handler: async (req: any, reply: any) => {
                const response = await this.yoga.handleNodeRequestAndResponse(req, reply, {
                    authUser: req.authUser,
                    rbac: req.rbac,
                    request: req
                })
                response.headers.forEach((value: string, key: string) => reply.header(key, value))
                reply.status(response.status)
                reply.send(response.body)
                return reply
            }
        })
    }

    async start(port: number) {
        await this.fastify.listen({port, host: '0.0.0.0'})
    }
}
