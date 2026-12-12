import {
  type CanActivate,
  Controller,
  Delete,
  type DynamicModule,
  Get,
  Inject,
  Injectable,
  type ModuleMetadata,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
  Patch,
  Post,
  type Provider,
  Req,
  Res,
  type Type,
  UseGuards,
} from '@nestjs/common';

import { HibiraChannel } from './decorators';

/**
 * Customer-managed Hibira Chat for NestJS: the chat lives in your database
 * (through `@hibira-io/node/chat-backend` on your Kysely connection), and
 * Hibira carries only hints on private channels.
 *
 * These are structural types of `@hibira-io/node/chat-backend`, so this
 * package has no hard dependency on it: install `@hibira-io/node` (≥ 0.2)
 * and `kysely` in the app.
 */
export interface ChatUserLike {
  id: string;
  name?: string;
  avatar_url?: string | null;
}

export interface ChatContextLike {
  user: ChatUserLike;
  tenant?: string | null;
}

export interface ChatBackendLike {
  readonly service: { canJoin(ctx: ChatContextLike, channel: string): Promise<boolean | null> } & Record<string, any>;
  readonly worker: unknown;
  context(req: any): Promise<ChatContextLike | null>;
  handle(
    ctx: ChatContextLike | null,
    req: { method: string; path: string; query: Record<string, string | undefined>; body: unknown },
  ): Promise<{ status: number; body?: unknown; headers?: Record<string, string> }>;
  migrate(): Promise<string[]>;
  close(): Promise<void>;
}

export const HIBIRA_CHAT_BACKEND = Symbol('HIBIRA_CHAT_BACKEND');

/** Options passed to `createChatBackend()` from `@hibira-io/node/chat-backend` (db, userNames, authorize, rateLimit, worker, …). */
export interface HibiraChatBackendOptions {
  /** Your Kysely instance (PostgreSQL, MySQL/MariaDB or SQLite). */
  db?: unknown;
  /** A backend you built with `createChatBackend()` yourself; the other options are then ignored. */
  backend?: ChatBackendLike;
  /** The signed-in user of a request. Default: `request.user` with `id` (or `sub`) and `name`. */
  user?: (request: any) => ChatUserLike | null | undefined | Promise<ChatUserLike | null | undefined>;
  /** The request's tenant, when the app has tenants. */
  tenant?: (request: any, user: ChatUserLike) => string | null | undefined | Promise<string | null | undefined>;
  /** Run `migrate()` when the module starts (handy in development). Default false: run `npx hibira-chat migrate`. */
  migrate?: boolean;
  /** Anything else `createChatBackend()` takes. */
  [option: string]: unknown;
}

/** Routes are fixed when the module is defined, so they sit outside the (possibly async) backend options. */
export interface HibiraChatRouteOptions {
  /** Route prefix. Default `api/chat`. */
  path?: string;
  /** Guards that sign the user in (your JWT/session guard that sets `request.user`). */
  guards?: Array<Type<CanActivate> | CanActivate>;
  /** Register the chat channel authorizers (`private-chat.*`, `private-chat-user.*`) with HibiraModule's auth route. Default true. */
  channels?: boolean;
}

export interface HibiraChatModuleOptions extends HibiraChatBackendOptions, HibiraChatRouteOptions {}

export interface HibiraChatModuleAsyncOptions extends HibiraChatRouteOptions, Pick<ModuleMetadata, 'imports'> {
  useFactory: (...args: any[]) => HibiraChatBackendOptions | Promise<HibiraChatBackendOptions>;
  inject?: any[];
}

function defaultUser(request: any): ChatUserLike | null {
  const u = request?.user;
  if (!u) return null;
  const id = u.id ?? u.sub ?? u.userId;
  if (id === undefined || id === null || id === '') return null;
  return { id: String(id), ...(typeof u.name === 'string' ? { name: u.name } : {}) };
}

function buildBackend(options: HibiraChatBackendOptions): ChatBackendLike {
  if (options.backend) return options.backend;
  let mod: any;
  try {
    mod = require('@hibira-io/node/chat-backend');
  } catch (e) {
    throw new Error(
      '@hibira-io/nestjs HibiraChatModule needs @hibira-io/node (0.2 or newer) and kysely: npm install @hibira-io/node kysely. ' +
        (e instanceof Error ? e.message : ''),
    );
  }
  const { user, tenant, migrate: _m, backend: _b, ...rest } = options;
  return mod.createChatBackend({
    ...rest,
    resolveUser: user ?? defaultUser,
    ...(tenant ? { resolveTenant: tenant } : {}),
  });
}

/** Authorizes `private-chat.{id}` and `private-chat-user.{id}` through HibiraModule's auth route. */
@Injectable()
export class HibiraChatChannels {
  constructor(@Inject(HIBIRA_CHAT_BACKEND) private readonly chat: ChatBackendLike) {}

  @HibiraChannel(/^private-chat\.(?<conversation>[^.]+)$/)
  async conversation(_user: unknown, _params: unknown, ctx: { channel: string; request: any }) {
    const c = await this.chat.context(ctx.request);
    return !!c && (await this.chat.service.canJoin(c, ctx.channel)) === true;
  }

  @HibiraChannel(/^private-chat-user\.(?<user>.+)$/)
  async user(_user: unknown, _params: unknown, ctx: { channel: string; request: any }) {
    const c = await this.chat.context(ctx.request);
    return !!c && (await this.chat.service.canJoin(c, ctx.channel)) === true;
  }
}

// [method, route template below the prefix, handler name]
const ROUTES: Array<[MethodDecorator & any, string, string]> = [
  [Get, 'me', 'me'],
  [Get, 'conversations', 'listConversations'],
  [Post, 'conversations', 'createConversation'],
  [Get, 'conversations/:conversation', 'getConversation'],
  [Patch, 'conversations/:conversation', 'updateConversation'],
  [Get, 'conversations/:conversation/members', 'listMembers'],
  [Post, 'conversations/:conversation/members', 'addMember'],
  [Delete, 'conversations/:conversation/members/:user', 'removeMember'],
  [Get, 'conversations/:conversation/messages', 'messages'],
  [Post, 'conversations/:conversation/messages', 'send'],
  [Patch, 'conversations/:conversation/messages/:seq', 'edit'],
  [Delete, 'conversations/:conversation/messages/:seq', 'remove'],
  [Post, 'conversations/:conversation/messages/:seq/reactions', 'react'],
  [Delete, 'conversations/:conversation/messages/:seq/reactions', 'unreact'],
  [Post, 'conversations/:conversation/read', 'read'],
  [Post, 'conversations/:conversation/typing', 'typing'],
  [Get, 'conversations/:conversation/search', 'search'],
];

function queryOf(request: any): Record<string, string> {
  const url: string = request.originalUrl ?? request.url ?? '';
  const i = url.indexOf('?');
  return i < 0 ? {} : Object.fromEntries(new URLSearchParams(url.slice(i + 1)));
}

export function createChatController(options: HibiraChatRouteOptions): Type {
  let prefix = options.path ?? 'api/chat';
  // Trim slashes without a regex (linear on any input).
  while (prefix.startsWith('/')) prefix = prefix.slice(1);
  while (prefix.endsWith('/')) prefix = prefix.slice(0, -1);

  @Controller(prefix)
  class HibiraChatController {
    constructor(@Inject(HIBIRA_CHAT_BACKEND) readonly chat: ChatBackendLike) {}

    async run(template: string, request: any, response: any) {
      const params = request.params ?? {};
      const path = '/' + template.replace(/:(\w+)/g, (_m, name) => encodeURIComponent(String(params[name] ?? '')));
      let ctx: ChatContextLike | null = null;
      let failed: { status: number; body?: unknown } | null = null;
      try {
        ctx = await this.chat.context(request);
      } catch {
        failed = { status: 500, body: { error: { code: 'error', message: 'Something went wrong.' } } };
      }
      const r = failed ?? (await this.chat.handle(ctx, { method: request.method, path, query: queryOf(request), body: request.body }));
      const res = response;
      if (typeof res.status === 'function') res.status(r.status);
      else res.code(r.status);
      for (const [k, v] of Object.entries((r as { headers?: Record<string, string> }).headers ?? {})) res.header(k, v);
      return r.status === 204 ? undefined : r.body;
    }
  }

  for (const [verb, template, name] of ROUTES) {
    Object.defineProperty(HibiraChatController.prototype, name, {
      value: function (this: HibiraChatController, request: any, response: any) {
        return this.run(template, request, response);
      },
      writable: true,
      configurable: true,
    });
    Object.defineProperty(HibiraChatController.prototype[name as keyof HibiraChatController], 'name', { value: name });
    Req()(HibiraChatController.prototype, name, 0);
    Res({ passthrough: true })(HibiraChatController.prototype, name, 1);
    const descriptor = Object.getOwnPropertyDescriptor(HibiraChatController.prototype, name)!;
    verb(template)(HibiraChatController.prototype, name, descriptor);
    Reflect.defineMetadata('design:paramtypes', [Object, Object], HibiraChatController.prototype, name);
  }
  if (options.guards?.length) UseGuards(...options.guards)(HibiraChatController);
  return HibiraChatController;
}

/** Starts and stops the backend with the app. */
@Injectable()
class HibiraChatLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(HIBIRA_CHAT_BACKEND) private readonly chat: ChatBackendLike,
    @Inject('HIBIRA_CHAT_MIGRATE') private readonly migrate: { value: boolean },
  ) {}

  async onModuleInit() {
    if (this.migrate.value) await this.chat.migrate();
  }

  async onApplicationShutdown() {
    await this.chat.close();
  }
}

/**
 * Customer-managed chat routes on your database.
 *
 * ```ts
 * HibiraModule.forRoot({ auth: { guards: [JwtAuthGuard] } }),
 * HibiraChatModule.forRoot({ db, guards: [JwtAuthGuard] }),
 * ```
 *
 * serves the chat spec routes under `/api/chat` and authorizes the chat
 * channels on HibiraModule's `hibira/auth` route.
 */
@Module({})
export class HibiraChatModule {
  static forRoot(options: HibiraChatModuleOptions): DynamicModule {
    const { path, guards, channels, ...backend } = options;
    return HibiraChatModule.build({ path, guards, channels }, [
      { provide: HIBIRA_CHAT_BACKEND, useFactory: () => buildBackend(backend) },
      { provide: 'HIBIRA_CHAT_MIGRATE', useValue: { value: backend.migrate === true } },
    ]);
  }

  static forRootAsync(options: HibiraChatModuleAsyncOptions): DynamicModule {
    const { path, guards, channels, imports, useFactory, inject } = options;
    let migrate = false;
    return HibiraChatModule.build(
      { path, guards, channels },
      [
        {
          provide: HIBIRA_CHAT_BACKEND,
          useFactory: async (...args: unknown[]) => {
            const o = await useFactory(...args);
            migrate = o.migrate === true;
            return buildBackend(o);
          },
          inject: inject ?? [],
        },
        { provide: 'HIBIRA_CHAT_MIGRATE', useFactory: () => ({ value: migrate }), inject: [HIBIRA_CHAT_BACKEND] },
      ],
      imports,
    );
  }

  private static build(routes: HibiraChatRouteOptions, providers: Provider[], imports: DynamicModule['imports'] = []): DynamicModule {
    return {
      module: HibiraChatModule,
      imports,
      controllers: [createChatController(routes)],
      providers: [...providers, HibiraChatLifecycle, ...(routes.channels === false ? [] : [HibiraChatChannels])],
      exports: [HIBIRA_CHAT_BACKEND],
    };
  }
}
