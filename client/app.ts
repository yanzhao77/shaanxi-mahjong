import type { ServerMessage, Snapshot, Tile, TurnAction } from '../shared/protocol.ts';
import { Drawing, ink } from './draw.ts';
import { background, header, home, lobby, rulesSheet, settlement } from './screens.ts';
import { gameTable } from './table.ts';
import { Connection } from './connection.ts';
import type { Platform, SocketStopReason } from './platform.ts';

export function startGame(platform: Platform) {
  let snapshot: Snapshot | undefined;
  let homeVisible = false;
  let dirty = true;
  let selected = -1;
  let rules = false;
  let offset = 0;
  let maxOffset = 0;
  let deadline: number | undefined;
  let seconds: number | undefined;
  let toast = '';
  let toastUntil = 0;
  let id = 0;
  let invite: string | undefined;
  let connectionStopped: SocketStopReason | undefined;
  let visible = true;

  const repaint = () => { dirty = true; };
  const d = new Drawing(platform, repaint);
  const key = () => `${Date.now().toString(36)}-${++id}`;
  const showToast = (value: string) => {
    toast = value;
    toastUntil = Date.now() + 2600;
    repaint();
  };

  function receive(message: Exclude<ServerMessage, { type: 'hello' }>) {
    if (message.type === 'error') {
      if (!network.session) snapshot = undefined;
      if (!(invite && message.code === 'missing' && !message.id)) showToast(message.message);
    }
    if (message.type === 'ack' && !network.session) {
      snapshot = undefined;
      homeVisible = true;
    }
    if (message.type !== 'snapshot' || message.snapshot.code !== network.session?.code) return;
    const next = message.snapshot;
    if (snapshot?.code === next.code && next.revision < snapshot.revision) return;
    if (snapshot?.code !== next.code || snapshot.round !== next.round || snapshot.step !== next.step) selected = -1;
    if (snapshot?.stage !== next.stage) {
      offset = 0;
      maxOffset = 0;
    }
    deadline = next.remainingMs === undefined ? undefined : Date.now() + next.remainingMs;
    snapshot = next;
  }

  function changed() {
    if (invite && network.token && !network.entry && !network.resuming) {
      const code = invite;
      invite = undefined;
      acceptInvite(code);
    }
    repaint();
  }

  const network = new Connection(platform, receive, changed, reason => {
    connectionStopped = reason;
    if (reason === 'replaced') showToast('座位已在另一台设备连接');
    repaint();
  });

  function openRoom(mode: Snapshot['mode']) {
    if (!network.token) return;
    if (network.session) return existing();
    homeVisible = false;
    network.enter({ type: 'create', mode, token: network.token });
  }

  function existing() {
    if (!network.session) return;
    showToast('请先返回当前牌桌');
  }

  function acceptInvite(code: string) {
    if (!/^\d{6}$/.test(code)) {
      showToast('请输入六位房号');
      return;
    }
    if (!network.token || network.resuming) {
      invite = code;
      return;
    }
    if (network.session) {
      if (network.session.code !== code) return existing();
      homeVisible = false;
    } else {
      homeVisible = false;
      network.enter({ type: 'join', code, token: network.token });
    }
    repaint();
  }

  function back() {
    if (!snapshot || !network.session) return;
    if (snapshot.stage !== 'playing' || snapshot.mode === 'practice') {
      if (network.token) network.act({ type: 'leave', id: key(), round: snapshot.round });
      else showToast('恢复连接后可以离桌');
    } else {
      homeVisible = true;
    }
    repaint();
  }

  function act(s: Snapshot, action: TurnAction) {
    network.act({ type: 'act', id: key(), round: s.round, step: s.step, action });
    selected = -1;
  }

  function tileTap(s: Snapshot, index: number, tile: Tile) {
    if (selected === index) act(s, { kind: 'discard', tile });
    else selected = index;
    repaint();
  }

  function toggleRules() {
    rules = !rules;
    offset = 0;
    maxOffset = 0;
    repaint();
  }

  function render(now: number) {
    const vp = platform.viewport();
    const physicalW = Math.round(vp.width * vp.ratio), physicalH = Math.round(vp.height * vp.ratio);
    if (platform.canvas.width !== physicalW) platform.canvas.width = physicalW;
    if (platform.canvas.height !== physicalH) platform.canvas.height = physicalH;
    d.reset(vp.ratio);
    background(d, vp);
    const bounds = { w: vp.width, top: vp.top + 5, bottom: vp.height - vp.bottom - 12 };
    const s = homeVisible ? undefined : snapshot;
    platform.setShareRoom?.(s?.stage === 'lobby' ? s.code : undefined);
    const ready = Boolean(network.token && !network.operation && !network.resuming);
    const showConnection = !network.token && Boolean(s);
    if (!s) {
      header(d, bounds, '', '', undefined, toggleRules);
      home(d, bounds, {
        ready, hasRoom: Boolean(network.session), starting: Boolean(network.entry), domainRejected: connectionStopped === 'domain',
        practice: () => openRoom('practice'), create: () => openRoom('friends'),
        join: () => platform.inputRoom('', acceptInvite, repaint),
        resume: () => { homeVisible = false; network.resume(); repaint(); },
      });
    } else {
      const title = s.stage === 'lobby' ? '好友房' : s.stage === 'result' ? '本局结算' : s.mode === 'practice' ? '人机练习' : '好友房';
      const detail = s.stage === 'lobby' ? '西安推倒胡' : `第 ${s.round} 局${s.mode === 'friends' ? `  ·  ${s.code}` : ''}`;
      header(d, bounds, title, detail, back, toggleRules);
      const content = { ...bounds, top: bounds.top + 59 };
      if (s.stage === 'lobby') {
        lobby(d, content, s, {
          ready: ready ? () => network.act({ type: 'ready', id: key() }) : undefined,
          share: () => platform.share(s.code),
          copy: () => { platform.copy(s.code); showToast('房号已复制'); },
        });
      } else if (s.stage === 'playing') {
        gameTable(d, {
          snapshot: s, width: bounds.w, top: content.top, bottom: bounds.bottom,
          remaining: deadline === undefined ? undefined : Math.max(0, deadline - now),
          selected, busy: !ready,
          onTile: (index, tile) => tileTap(s, index, tile), onAction: action => act(s, action),
        });
      } else {
        const canRepeat = ready && s.players.every(player => player.occupied) && !s.players[s.you].rematch;
        const limit = settlement(d, content, s, rules ? 0 : offset,
          canRepeat ? () => network.act({ type: 'again', id: key(), round: s.round }) : undefined);
        if (!rules) maxOffset = limit;
      }
    }
    if (showConnection || connectionStopped === 'replaced') {
      const label = connectionStopped === 'domain' ? '域名校验失败' : connectionStopped === 'replaced' ? '重新连接' : '正在重连…';
      d.button({ x: (vp.width - 126) / 2, y: bounds.top + 48, w: 126, h: 33 }, label,
        connectionStopped === 'replaced' ? () => { connectionStopped = undefined; network.start(); repaint(); } : undefined, { compact: true });
    }
    if (rules) maxOffset = rulesSheet(d, vp, offset, toggleRules);
    if (toast && now < toastUntil) {
      const width = Math.min(vp.width - 32, toast.length * 15 + 38);
      const toastX = (vp.width - width) / 2;
      d.rect(toastX, bounds.bottom - 126, width, 40, '#0d2d25', 8, '#7e9f8a');
      d.text(toast, vp.width / 2, bounds.bottom - 106, 14, ink.cream, 'center');
    }
  }

  platform.onTouch((point, distance) => {
    if (distance < 8) d.tap(point);
  });
  platform.onScroll(delta => {
    if (!rules && (homeVisible || snapshot?.stage !== 'result')) return;
    offset = Math.min(maxOffset, Math.max(0, offset + delta));
    repaint();
  });
  platform.onResize(repaint);
  platform.onShow(code => {
    visible = true;
    connectionStopped = undefined;
    if (code) invite = code;
    network.start();
    changed();
  });
  platform.onHide(() => { visible = false; network.stop(); });
  setInterval(() => {
    if (!visible) return;
    const now = Date.now();
    const next = deadline === undefined ? undefined : Math.max(0, Math.ceil((deadline - now) / 1000));
    if (next !== seconds) {
      seconds = next;
      dirty = true;
    }
    if (toast && now >= toastUntil) {
      toast = '';
      dirty = true;
    }
    if (dirty) {
      dirty = false;
      render(now);
    }
  }, 32);
}
