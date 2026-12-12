# Changelog

## Unreleased

- **Customer-managed chat**: `HibiraChatModule.forRoot()` / `forRootAsync()` serves the shared chat spec routes (chat-ui PROTOCOL v1.1) under `/api/chat` on the app's own database through `@hibira-io/node/chat-backend` (optional peers `@hibira-io/node` ≥ 0.2 and `kysely`), with your guards for sign-in, and registers `private-chat.*` / `private-chat-user.*` authorizers on HibiraModule's auth route. `HIBIRA_CHAT_BACKEND` injects the backend. Passes the shared conformance suite on Express and Fastify with SQLite, PostgreSQL and MySQL.

## 0.4.0

- Waiting rooms: `WaitingRoom(room, { failOpen: true })` (off by default) lets visitors without a pass through when the Hibira waiting page can't be reached (timeout, network error or 5xx, checked with a 1.5 s timeout and cached 15 s). `@HibiraFailOpen()` marks those requests; `onFailOpen` is called for each; `queueReachable()` is the check on its own.

## 0.3.0

- Chat API: `hibira.chat` (`putConversation`, `getConversation`, `deleteConversation`, `addMembers`, `removeMember`, `sendMessage`, `listMessages`, `markRead`, `systemMessage`, `userConversations`, `request`), `HibiraChatError`.
- Live Chat verified visitors: `hibira.liveChatIdentity(user)` with the `liveChatIdentitySecret` option (`HIBIRA_LIVECHAT_IDENTITY_SECRET`), and `liveChatUserHash()`.

## 0.2.0

- Waiting rooms: `consumer.apply(WaitingRoom('presale')).forRoutes(...)`
  sends visitors without a pass to the Hibira queue and lets them in with a
  signed pass kept in an HttpOnly cookie; `@HibiraPass()` reads it.
  `verifyPass()` and `waitingRoomUrl()` are exported. Express and Fastify.
- README: cover image and screenshots of the new example app (`npm run example`).

## 0.1.0

- `HibiraModule.forRoot()` / `forRootAsync()`, configured from options or
  `HIBIRA_*` environment variables; global by default.
- `HibiraService`: trigger, batch, send to users, channel and presence
  reads, channel and user signatures, `clientConfig()`, `verifyWebhook()`.
- `@HibiraChannel()` authorizers with `{param}` patterns and the
  `/hibira/auth` and `/hibira/user-auth` routes for pusher-js and Laravel
  Echo, behind your own guards.
- `@OnHibiraWebhook()` handlers and the `/hibira/webhook` route, with
  previous-secret support during rotations.
- `@Broadcast()` publishes a route's result, leaving out `X-Socket-ID`.
- `hibira.stream()` / `streamToChannel()`: the @hibira-io/react, vue and
  nuxt stream protocol.
- Approvals: `requestApproval()`, `getApproval()`, `waitForApproval()`.
- `HibiraPushService`: publish to interests and users, user tokens, delete
  users.
- Nest 10, 11 and 12; Express and Fastify.
