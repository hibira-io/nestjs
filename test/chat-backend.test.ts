// HibiraChatModule (customer-managed chat) on Express and Fastify, against
// SQLite / PostgreSQL / MySQL (CHAT_DB), plus the shared conformance suite
// when CHAT_CONFORMANCE points at chat-ui's spec/conformance/conformance.test.mjs.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, describe, it } from 'node:test';

import { type CanActivate, type ExecutionContext, Injectable, type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';

import { HIBIRA_CHAT_BACKEND, HibiraChatModule, HibiraModule } from '../src';
import { creds } from './helpers';

let chatBackend: any;
let kysely: any;
try {
  chatBackend = require('@hibira-io/node/chat-backend');
  kysely = require('kysely');
} catch {
  chatBackend = null;
}

const KIND = process.env.CHAT_DB ?? 'sqlite';
function testDb(): any {
  const { Kysely, MysqlDialect, PostgresDialect, SqliteDialect } = kysely;
  if (KIND === 'postgres') {
    const { Pool } = require('pg');
    return new Kysely({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: process.env.CHAT_DB_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/chat' }) }) });
  }
  if (KIND === 'mysql') {
    const mysql = require('mysql2');
    return new Kysely({ dialect: new MysqlDialect({ pool: mysql.createPool({ uri: process.env.CHAT_DB_URL ?? 'mysql://root:root@127.0.0.1:3306/chat', timezone: 'Z', allowPublicKeyRetrieval: true }) }) });
  }
  const Database = require('better-sqlite3');
  return new Kysely({ dialect: new SqliteDialect({ database: new Database(':memory:') }) });
}

let skip: string | false = false;
if (!chatBackend) skip = 'install @hibira-io/node ≥ 0.2 and kysely to run these';
else {
  try {
    if (KIND === 'sqlite') new (require('better-sqlite3'))(':memory:').close();
  } catch {
    skip = 'better-sqlite3 needs Node 22+';
  }
}

const USERS: Record<string, { id: string | number; name: string; team: string }> = {
  'token-a': { id: 1001, name: 'Aoi', team: 't1' },
  'token-b': { id: 'b-uuid-7f3e', name: 'Ben', team: 't1' },
  'token-c': { id: 1003, name: 'Chie', team: 't1' },
  'token-t': { id: 1001, name: 'Other team', team: 't2' },
};

// Your JWT/session guard: sets request.user, lets guests through (routes answer 401).
@Injectable()
class BearerGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    const h = String(req.headers.authorization ?? '');
    if (h.startsWith('Bearer ')) req.user = USERS[h.slice(7)];
    return true;
  }
}

for (const platform of ['express', 'fastify'] as const) {
  describe(`HibiraChatModule on ${platform} (${KIND})`, { skip }, () => {
    let app: INestApplication;
    let base: string;
    const published: Array<{ channels: string[]; event: string; data: Record<string, unknown> }> = [];
    const db = skip ? null : testDb();

    before(async () => {
      if (KIND !== 'sqlite') {
        for (const t of ['chat_outbox', 'chat_reactions', 'chat_messages', 'chat_conversation_members', 'chat_conversations', 'chat_migrations']) {
          await db.schema.dropTable(t).ifExists().execute();
        }
      }
      @Module({
        imports: [
          HibiraModule.forRoot({ ...creds, auth: { guards: [BearerGuard] } }),
          HibiraChatModule.forRoot({
            db,
            guards: [BearerGuard],
            tenant: (req: any) => req.user?.team,
            migrate: true,
            hibira: { appId: creds.appId, key: creds.key, secret: creds.secret },
            publisher: async (channels: string[], event: string, data: Record<string, unknown>) => void published.push({ channels, event, data }),
            rateLimit: { sendsPerMinute: 1000, readsPerMinute: 1000 },
            worker: { pollMs: 50 },
          }),
        ],
      })
      class AppModule {}
      app =
        platform === 'fastify'
          ? await NestFactory.create(AppModule, new FastifyAdapter(), { logger: false })
          : await NestFactory.create(AppModule, { logger: false });
      await app.listen(0, '127.0.0.1');
      base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
    });

    after(async () => {
      await app?.close();
      await db?.destroy();
    });

    const call = async (token: string | null, method: string, path: string, body?: unknown) => {
      const res = await fetch(base + path, {
        method,
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : undefined, headers: res.headers };
    };

    it('serves the spec routes on the app database with the app user', async () => {
      assert.equal((await call(null, 'GET', '/api/chat/conversations')).status, 401);
      const me = await call('token-a', 'GET', '/api/chat/me');
      assert.deepEqual(me.json, { user: { id: '1001', name: 'Aoi', avatar_url: null }, user_channel: 'private-chat-user.1001' });
      assert.equal(me.headers.get('x-hibira-chat-spec'), '1.1');
      const created = await call('token-a', 'POST', '/api/chat/conversations', { type: 'group', title: 'Ops', members: ['b-uuid-7f3e'] });
      assert.equal(created.status, 201);
      const id = created.json.conversation.id;
      const sent = await call('token-b', 'POST', `/api/chat/conversations/${id}/messages`, { text: 'hello from Nest', client_id: 'k1' });
      assert.equal(sent.status, 201);
      assert.equal((await call('token-b', 'POST', `/api/chat/conversations/${id}/messages`, { text: 'hello from Nest', client_id: 'k1' })).status, 200);
      assert.equal((await call('token-c', 'GET', `/api/chat/conversations/${id}/messages`)).status, 404);
      assert.equal((await call('token-t', 'GET', `/api/chat/conversations/${id}`)).status, 404, 'other tenant');
      assert.equal((await call('token-b', 'DELETE', `/api/chat/conversations/${id}/messages/1`)).status, 200);
      assert.equal((await call('token-a', 'DELETE', `/api/chat/conversations/${id}/members/b-uuid-7f3e`)).status, 204);
      const rows = await db.selectFrom('chat_messages').selectAll().execute();
      assert.equal(rows.length, 1, 'stored in the app database');
      const backend = app.get(HIBIRA_CHAT_BACKEND);
      await backend.worker.drain();
      assert.ok(published.some((p) => p.event === 'message' && p.channels.includes(`private-chat.${id}`)));
      assert.ok(!JSON.stringify(published).includes('hello from Nest'), 'hints only');
    });

    it('authorizes chat channels on HibiraModule’s auth route', async () => {
      const created = await call('token-a', 'POST', '/api/chat/conversations', { type: 'direct', members: ['1003'] });
      const id = created.json.conversation.id;
      const auth = (token: string, channel: string) =>
        fetch(base + '/hibira/auth', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ socket_id: '123.456', channel_name: channel }).toString(),
        });
      const ok = await auth('token-a', `private-chat.${id}`);
      assert.equal(ok.status, 200);
      assert.match((await ok.json()).auth, new RegExp(`^${creds.key}:[0-9a-f]{64}$`));
      assert.equal((await auth('token-b', `private-chat.${id}`)).status, 403);
      assert.equal((await auth('token-a', 'private-chat-user.1001')).status, 200);
      assert.equal((await auth('token-a', 'private-chat-user.1003')).status, 403);
    });

    it('passes the shared conformance suite', { skip: !process.env.CHAT_CONFORMANCE && 'set CHAT_CONFORMANCE' }, async () => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        CHAT_BASE_URL: `${base}/api/chat`,
        CHAT_AUTH_URL: `${base}/hibira/auth`,
        CHAT_TOKEN_A: 'token-a',
        CHAT_TOKEN_B: 'token-b',
        CHAT_TOKEN_C: 'token-c',
        CHAT_TOKEN_T: 'token-t',
      };
      delete env.NODE_TEST_CONTEXT; // otherwise the child test run is skipped as "recursive"
      const child = spawn(process.execPath, ['--test', '--test-reporter=spec', process.env.CHAT_CONFORMANCE!], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      const code = await new Promise((r) => child.on('exit', r));
      if (process.env.CHAT_CONFORMANCE_LOG) require('node:fs').appendFileSync(process.env.CHAT_CONFORMANCE_LOG, out);
      console.log(out.split('\n').filter((l) => /^(✔|✖|ℹ (pass|fail|skipped))/.test(l.trim())).join('\n'));
      assert.equal(code, 0, out);
      assert.match(out, /ℹ pass 17\b/, 'all 17 conformance tests ran');
      assert.match(out, /ℹ fail 0\b/);
    });
  });
}
