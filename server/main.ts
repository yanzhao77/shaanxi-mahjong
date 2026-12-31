import { createGameServer } from './http.ts';

const port = Number(process.env.PORT ?? 4399);
const host = process.env.HOST ?? '127.0.0.1';
const server = createGameServer(process.env.MAHJONG_DB ?? '.data/rooms.sqlite');
server.http.listen(port, host, () => {
  const address = server.http.address();
  console.log(JSON.stringify({ event: 'game.listening', host, port: typeof address === 'object' ? address?.port : port }));
});
process.once('SIGINT', () => void server.close());
process.once('SIGTERM', () => void server.close());
