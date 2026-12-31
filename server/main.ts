import { createGameServer } from './http.ts';
import { serverConfig } from '../shared/environment.ts';

const { environment, host, port, database, identity } = serverConfig(process.env);
const server = createGameServer(database, undefined, undefined, identity);
server.http.listen(port, host, () => {
  console.log(JSON.stringify({ event: 'game.listening', environment, host, port }));
});
let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  server.close().catch(() => {
    process.exitCode = 1;
    console.error(JSON.stringify({ event: 'game.shutdown_failed' }));
  });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
