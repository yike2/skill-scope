// The custom Node server: Next.js plus the Runtime WebSocket (docs/tech/web.md 3.2, 4.1).
import { createServer } from 'node:http';
import next from 'next';

// Dev mode only with NODE_ENV=development (dev:server and the E2E, docs/tech/web.md 1.11); any
// other value serves the production build.
const app = next({ dev: process.env.NODE_ENV === 'development', dir: import.meta.dirname });
const handle = app.getRequestHandler();
await app.prepare();
// Imported only now: they load next/server.js, which needs the environment prepare() sets up.
const { loggableError } = await import('./src/server/db.ts');
const { failOpenRequestsAtStartup } = await import('./src/server/grading-requests.ts');
const { runtimeUpgrade } = await import('./src/server/socket.ts');
// No daemon is connected yet, so no open request can finish (1.4).
await failOpenRequestsAtStartup();
const server = createServer((request, response) => {
  handle(request, response).catch((cause: unknown) => {
    console.error('server: internal error', loggableError(cause));
    if (!response.headersSent) response.statusCode = 500;
    response.end();
  });
});
server.on('upgrade', runtimeUpgrade(app.getUpgradeHandler()));
server.listen(Number(process.env.PORT ?? 3000));
