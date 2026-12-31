import { phrases, winds, type Profile, type RoomRules, type ServerMessage, type Snapshot, type Tile, type TurnAction } from '../shared/protocol.ts';
import { accountPage, defaultSettings, feedbackPage, profileName, profilePage, settingsPage, type Settings } from './account-screens.ts';
import { Drawing, ink } from './draw.ts';
import { background, header, home, leaveDialog, lobby, rulesSheet, settlement } from './screens.ts';
import { gameTable } from './table.ts';
import { Connection } from './connection.ts';
import type { Platform, SocketStopReason } from './platform.ts';
import { confirmPanel, roomEditor, roundLabel, voteStrip } from './room-screens.ts';
import { archivedSnapshot, historyScreen, matchScreen, resultLabels, type ArchivedRound, type HistoryPage, type MatchPage, type Mode } from './history-screens.ts';
import { TableEffects } from './effects.ts';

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
  let offeredRoom: string | undefined;
  let joiningRoom: string | undefined;
  let confirmingLeave = false;
  let connectionStopped: SocketStopReason | undefined;
  let visible = true;
  let page: 'account' | 'profile' | 'settings' | 'feedback' | 'privacy' | 'history' | 'create' | 'roomRules' | 'record' | 'match' | undefined;
  let fromAccount = false;
  let profileDraft: Profile | undefined;
  let settings: Settings = { ...defaultSettings };
  let settingsOwner: string | undefined;
  let feedback = { category: 0, text: '', receipt: undefined as string | undefined, recordId: undefined as string | undefined };
  let feedbackId: string | undefined;
  let feedbackBusy = false;
  let savingDraft = false;
  let quit = false;
  let roomDraft: RoomRules = { rounds: 4, hints: false };
  let modal: { title: string; words: string[]; buttons: Parameters<typeof confirmPanel>[4] } | undefined;
  let voteSeconds: number | undefined;
  let reserveSeconds: string | undefined;
  let mode: Mode = 'friends';
  let historyData: HistoryPage | undefined;
  let historyRequest: { id: string; more: boolean } | undefined;
  let historyError: string | undefined;
  let historyScroll = 0;
  let record: ArchivedRound | undefined;
  let match: MatchPage | undefined;
  let detailId: string | undefined;
  let matchId: string | undefined;
  let detailRequest: string | undefined;
  let detailError: string | undefined;
  let detailBack: 'history' | 'match' = 'history';
  let matchBack: 'record' | undefined;
  let matchInRoom = false;
  const effects = new TableEffects();
  let notice: ReturnType<TableEffects['play']>;
  let chat: { id: string; label: string; until: number } | undefined;

  const repaint = () => { dirty = true; };
  const d = new Drawing(platform, repaint);
  const key = () => `${Date.now().toString(36)}-${++id}`;
  const showToast = (value: string) => {
    toast = value;
    toastUntil = Date.now() + 2600;
    repaint();
  };
  const copy = async (value: string, success: string) => showToast(await platform.copy(value) ? success : '复制失败，请重试');

  function navigate(next: typeof page, account = false) {
    page = next;
    fromAccount = account;
    offset = 0;
    maxOffset = 0;
    quit = false;
    modal = undefined;
    selected = -1;
    if (next !== 'profile') savingDraft = false;
    repaint();
  }

  const closeModal = () => { modal = undefined; repaint(); };
  function confirmAction(title: string, words: string[], label: string, run: () => void, risk = false) {
    modal = { title, words, buttons: [
      { label: '取消', click: closeModal },
      { label, click: () => { closeModal(); run(); }, style: risk ? 'win' : 'gold' },
    ] };
    repaint();
  }

  function receive(message: Exclude<ServerMessage, { type: 'hello' }>) {
    if (message.type === 'event' && visible && !homeVisible && network.token &&
      (message.event.round === undefined || message.event.round === snapshot?.round)) {
      const now = Date.now();
      const hint = effects.play(message.event, snapshot?.instanceId, snapshot?.you, now,
        now + network.serverOffset - message.event.at, settings, platform);
      if (hint && (message.event.kind !== 'draw' || !notice || notice.until - now < 650)) notice = hint;
    }
    if (message.type === 'chat' && visible && settings.messages && snapshot?.instanceId === message.instanceId &&
      chat?.id !== message.id && Date.now() + network.serverOffset - message.at < 3000) {
      const from = message.seat === null ? '观众' : `${winds[message.seat]}家`;
      chat = { id: message.id, label: `${from} · ${phrases[message.phrase]}`, until: Date.now() + 2300 };
    }
    if (message.type === 'error') {
      if (page === 'profile' && profileDraft && message.profile) profileDraft = { ...profileDraft, version: message.profile.version };
      if (message.id && message.id === historyRequest?.id) {
        historyRequest = undefined;
        historyError = message.message;
      }
      if (message.id && message.id === detailRequest) {
        detailRequest = undefined;
        detailError = message.message;
      }
      if (message.id === feedbackId) feedbackBusy = false;
      if (!network.session) snapshot = undefined;
      if (joiningRoom || !message.id) {
        if (message.code === 'full' && joiningRoom) offeredRoom = joiningRoom;
        joiningRoom = undefined;
      }
      if (!(network.loginError && !network.token) && !(invite && message.code === 'missing' && !message.id)) showToast(message.message);
    }
    if (message.type === 'profile') {
      showToast('资料已保存');
      if (page === 'profile') navigate('account');
    }
    if (message.type === 'auth' && !message.takeover) {
      if (!message.active && !network.session) {
        snapshot = undefined;
        matchInRoom = false;
      }
      if (savingDraft && page === 'profile' && profileDraft && message.profile.gameId === profileDraft.gameId &&
        message.profile.version > profileDraft.version && message.profile.nickname === profileDraft.nickname &&
        message.profile.avatar === profileDraft.avatar) {
        showToast('资料已保存');
        navigate('account');
      }
    }
    if (message.type === 'feedback' && message.id === feedbackId) {
      feedbackBusy = false;
      feedback = { ...feedback, receipt: message.receipt };
    }
    if (message.type === 'history' && message.id === historyRequest?.id) {
      const records = historyRequest.more && historyData
        ? [...new Map([...historyData.records, ...message.records].map(record => [record.id, record])).values()] : message.records;
      historyData = { ...message, records };
      historyRequest = undefined;
    }
    if (message.type === 'record' && message.id === detailRequest) {
      record = message;
      detailRequest = undefined;
    }
    if (message.type === 'match' && message.id === detailRequest) {
      match = message;
      detailRequest = undefined;
    }
    if (message.type === 'session') {
      joiningRoom = undefined;
      offeredRoom = undefined;
      if (page === 'create') navigate(undefined);
      if (snapshot && snapshot.instanceId !== message.session.instanceId) homeVisible = false;
    }
    if (message.type === 'ack' && !network.session) {
      snapshot = undefined;
      homeVisible = true;
    }
    if (message.type === 'tableClosed') {
      snapshot = undefined;
      homeVisible = true;
      showToast('牌桌已解散');
    }
    if (message.type !== 'snapshot' || message.snapshot.code !== network.session?.code) return;
    const next = message.snapshot;
    if (snapshot?.instanceId === next.instanceId && snapshot && next.revision < snapshot.revision) return;
    if (!snapshot || snapshot.instanceId !== next.instanceId || snapshot.you !== next.you || snapshot.round !== next.round || snapshot.step !== next.step) selected = -1;
    if (snapshot?.code === next.code && snapshot.you === null && next.you !== null) {
      homeVisible = false;
      showToast('已补位');
    }
    if (next.stage !== 'playing') confirmingLeave = false;
    if (snapshot?.stage !== next.stage) {
      offset = 0;
      maxOffset = 0;
      modal = undefined;
      if (page === 'roomRules') navigate(undefined);
    }
    if (snapshot?.instanceId !== next.instanceId) {
      notice = undefined;
      chat = undefined;
    }
    if (next.finished === 'complete' && snapshot?.finished !== 'complete') matchInRoom = true;
    deadline = next.remainingMs === undefined ? undefined : Date.now() + next.remainingMs;
    snapshot = next;
  }

  function changed() {
    const gameId = network.profile?.gameId;
    if (gameId !== settingsOwner) {
      settingsOwner = gameId;
      navigate(undefined);
      snapshot = undefined;
      deadline = undefined;
      seconds = undefined;
      homeVisible = !gameId;
      confirmingLeave = false;
      matchInRoom = false;
      notice = undefined;
      chat = undefined;
      joiningRoom = network.entry?.type === 'join' ? network.entry.code : undefined;
      offeredRoom = undefined;
      profileDraft = undefined;
      feedback = { category: 0, text: '', receipt: undefined, recordId: undefined };
      feedbackId = undefined;
      feedbackBusy = false;
      historyData = undefined;
      historyRequest = undefined;
      historyError = undefined;
      historyScroll = 0;
      record = undefined;
      match = undefined;
      detailId = undefined;
      matchId = undefined;
      detailRequest = undefined;
      detailError = undefined;
      settings = { ...defaultSettings };
      if (gameId) {
        try {
          const stored = JSON.parse(platform.get(`mahjong.settings.${gameId}`) ?? '{}') as Partial<Settings>;
          for (const key of Object.keys(settings) as (keyof Settings)[]) {
            if (typeof stored[key] === 'boolean') settings[key] = stored[key];
          }
        } catch { /* Recover with the default settings. */ }
      }
    }
    if (network.token) connectionStopped = undefined;
    if (!network.token) {
      feedbackBusy = false;
      if (historyRequest) {
        historyRequest = undefined;
        historyError = '连接中断，请重试';
      }
      if (detailRequest) {
        detailRequest = undefined;
        detailError = '连接中断，请重试';
      }
    }
    if (invite && network.token && !network.loggingOut && !network.entry && !network.resuming &&
      (!network.session || Boolean(snapshot && snapshot.instanceId === network.session.instanceId))) {
      const code = invite;
      invite = undefined;
      enterRoom(code);
    }
    repaint();
  }

  const network = new Connection(platform, receive, changed, reason => {
    connectionStopped = reason;
    if (reason === 'replaced') showToast('座位已在另一台设备连接');
    repaint();
  });
  if (network.entry?.type === 'join') joiningRoom = network.entry.code;

  function openRoom(mode: Snapshot['mode'], rules?: RoomRules) {
    if (!network.token || network.entry || network.resuming) return;
    if (network.session) return existing();
    homeVisible = false;
    network.enter({ type: 'create', mode, token: network.token, rules });
  }

  function existing() {
    if (!network.session) return;
    showToast('请先返回当前牌桌');
  }

  function enterRoom(code: string, type: 'join' | 'watch' = 'join') {
    if (!/^\d{6}$/.test(code)) {
      showToast('请输入六位房号');
      return;
    }
    if (!network.token || network.resuming || network.entry) return;
    if (network.session) {
      if (network.session.code !== code) {
        const original = snapshot;
        if (!original) return;
        confirmAction('切换牌桌', [`当前牌桌 ${original.code} · 目标牌桌 ${code}`, '切换成功后将离开当前座位。'],
          type === 'watch' ? '切换观战' : '确认切换', () => {
            joiningRoom = type === 'join' ? code : undefined;
            network.act({ type: 'switch', code, id: key(), round: original.round, watch: type === 'watch' });
            homeVisible = true;
          });
        return;
      }
      homeVisible = false;
    } else {
      homeVisible = false;
      joiningRoom = type === 'join' ? code : undefined;
      offeredRoom = undefined;
      network.enter({ type, code, token: network.token });
    }
    repaint();
  }

  function leave() {
    if (!snapshot || !network.session) return;
    confirmingLeave = false;
    if (network.token) network.act({ type: 'leave', id: key(), round: snapshot.round, watching: snapshot.you === null });
    else showToast('恢复连接后可以离桌');
    repaint();
  }

  function back() {
    if (!snapshot || !network.session) return;
    if (snapshot.finished) {
      network.clearFinishedTable();
      snapshot = undefined;
      matchInRoom = false;
    }
    homeVisible = true;
    modal = undefined;
    offset = 0;
    selected = -1;
    repaint();
  }

  function loadHistory(more = false) {
    const id = key();
    historyError = undefined;
    if (network.query({ type: 'history', id, mode, cursor: more ? historyData?.cursor : undefined })) historyRequest = { id, more };
    else historyError = '恢复连接后重试';
    repaint();
  }

  function openHistory(account: boolean, preserve = false) {
    navigate('history', account);
    if (preserve) offset = historyScroll;
    else {
      historyScroll = 0;
      historyData = undefined;
      loadHistory();
    }
  }

  function loadDetail(kind: 'record' | 'match') {
    const id = key();
    detailError = undefined;
    const command = kind === 'match' ? { type: kind, id, matchId: matchId! } : { type: kind, id, recordId: detailId! };
    if (network.query(command)) detailRequest = id;
    else detailError = '恢复连接后重试';
    repaint();
  }

  function openRecord(id: string, back: typeof detailBack = 'history') {
    if (page === 'history') historyScroll = offset;
    detailBack = back;
    detailId = id;
    record = undefined;
    navigate('record');
    loadDetail('record');
  }

  function openMatch(id: string, back?: typeof matchBack) {
    matchBack = back;
    matchId = id;
    match = undefined;
    navigate('match');
    loadDetail('match');
  }

  function sharePreview(lines: string[]) {
    confirmAction('分享预览', lines, '确认分享', () => {
      void platform.shareResult(lines.join(' · ')).then(ok => { if (!ok) showToast('分享未完成'); });
    });
  }

  function shareRound(s: Snapshot) {
    const mine = s.resultParticipants?.find(p => p.seat === s.resultYou)?.points;
    const summary = `第 ${s.round} 局 · ${resultLabels[s.result!.kind]}`;
    sharePreview(['陕西麻将 · 西安推倒胡', summary, ...(mine === undefined ? [] : [`本局得失 ${mine > 0 ? '+' : ''}${mine} 分`])]);
  }

  function backFromPage() {
    if (page === 'record') {
      if (detailBack === 'match' && match) navigate('match');
      else openHistory(false, true);
    } else if (page === 'match' && matchBack === 'record' && record) navigate('record');
    else navigate(fromAccount ? 'account' : undefined);
  }

  function inspectPlayer(player: Snapshot['players'][number]) {
    modal = { title: profileName(player.profile, `${winds[player.seat]}家`, true),
      words: [`${winds[player.seat]}家 · ${player.online ? '在线' : '离线'} · 总分 ${player.score}`],
      buttons: [{ label: '关闭', click: closeModal }] };
    repaint();
  }

  function manage(s: Snapshot) {
    const buttons: Parameters<typeof confirmPanel>[4] = [{ label: '返回', click: closeModal }];
    if (s.stage === 'lobby' && s.host === s.you) {
      buttons.push({ label: '更改房规', click: () => { roomDraft = { ...s.rules! }; navigate('roomRules'); } });
    }
    buttons.push({ label: s.round ? '发起解散' : '解散房间', style: 'win', click: () =>
      confirmAction('确认解散', [s.round ? '在座玩家全部同意后解散。' : '所有牌友将返回大厅。'],
        '确认解散', () => network.act({ type: 'dismiss', id: key(), round: s.round, confirmed: true }), true),
    });
    modal = { title: '管理房间', words: [`${s.code} · ${roundLabel(s.rules)}`], buttons };
    repaint();
  }

  function openChat(s: Snapshot) {
    modal = { title: '快捷消息', words: [], buttons: phrases.map((label, phrase) => ({
      label, click: () => {
        closeModal();
        network.act({ type: 'chat', id: key(), round: s.round, phrase });
      },
    })) };
    repaint();
  }

  function act(s: Snapshot, action: TurnAction) {
    network.act({ type: 'act', id: key(), round: s.round, step: s.step, action });
    selected = -1;
  }

  function tileTap(s: Snapshot, index: number, tile: Tile) {
    if (selected === index) act(s, { kind: 'discard', tile });
    else {
      selected = index;
      if (settings.vibration) platform.vibrate();
    }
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
    const s = homeVisible || network.takingOver ? undefined : snapshot;
    platform.setShareRoom?.(s?.stage === 'lobby' ? s.code : undefined);
    const ready = Boolean(network.token && !network.loggingOut && !network.operation && !network.resuming);
    const showConnection = !network.token && Boolean(s || page);
    if (page) {
      const titles = { account: '我的', profile: '编辑资料', settings: '设置', feedback: '提交反馈', privacy: '隐私与账号',
        history: '战绩和统计', create: '开好友房', roomRules: '修改房规', record: '战绩详情', match: '整场明细' };
      header(d, bounds, titles[page], '', backFromPage, toggleRules);
      const content = { ...bounds, top: bounds.top + 62 };
      if (page === 'create' || page === 'roomRules') {
        const editing = page === 'roomRules';
        roomEditor(d, content, roomDraft, draft => { roomDraft = draft; repaint(); },
          ready && !network.entry ? () => {
            if (editing && s) {
              network.act({ type: 'rules', id: key(), round: s.round, rules: roomDraft });
              navigate(undefined);
            } else openRoom('friends', roomDraft);
          } : undefined, editing);
      } else if (page === 'account' && network.profile) {
        const profile = network.profile;
        accountPage(d, content, profile, {
          copy: () => void copy(profile.gameId, '游戏 ID 已复制'),
          edit: () => { profileDraft = { ...profile }; navigate('profile', true); },
          history: () => openHistory(true), settings: () => navigate('settings', true),
          help: toggleRules, privacy: () => navigate('privacy', true), feedback: () => navigate('feedback', true),
        });
      } else if (page === 'profile' && profileDraft) {
        profilePage(d, content, profileDraft, (field, value) => {
          if (network.editingProfile) return;
          savingDraft = false;
          profileDraft = { ...profileDraft!, [field]: value };
          repaint();
        }, ready && !network.editingProfile ? () => {
          const draft = profileDraft!;
          savingDraft = true;
          network.changeProfile(draft.nickname, draft.avatar, draft.version);
          repaint();
        } : undefined);
      } else if (page === 'settings') {
        settingsPage(d, content, settings, key => {
          settings = { ...settings, [key]: !settings[key] };
          if (key === 'voice' && settings.voice) settings.dialect = false;
          if (key === 'dialect' && settings.dialect) settings.voice = false;
          if (key === 'sound' && !settings.sound) platform.stopSound('effect');
          if ((key === 'voice' || key === 'dialect') && !settings[key]) platform.stopSound('voice');
          if (key === 'messages' && !settings.messages) chat = undefined;
          if (key === 'reducedMotion') notice = undefined;
          if (settingsOwner) platform.put(`mahjong.settings.${settingsOwner}`, JSON.stringify(settings));
          repaint();
        }, platform.dialect);
      } else if (page === 'feedback') {
        const updateFeedback = (change: { category?: number; text?: string; recordId?: string }) => {
          feedback = { ...feedback, ...change, receipt: undefined };
          feedbackId = undefined;
          repaint();
        };
        feedbackPage(d, content, feedback, {
          select: category => { if (!feedbackBusy) updateFeedback({ category }); },
          write: () => {
            if (!feedbackBusy) platform.inputFeedback(feedback.text, text => updateFeedback({ text }), repaint);
          },
          submit: ready && feedback.text && !feedbackBusy && !feedback.receipt ? () => {
            feedbackId ??= key();
            feedbackBusy = network.query({ type: 'feedback', id: feedbackId, category: feedback.category, text: feedback.text, recordId: feedback.recordId });
            repaint();
          } : undefined,
          copy: () => { if (feedback.receipt) void copy(feedback.receipt, '回执已复制'); },
          link: snapshot?.recordId && snapshot.resultYou != null && !feedbackBusy
            ? () => updateFeedback({ recordId: feedback.recordId ? undefined : snapshot?.recordId }) : undefined,
        });
      } else if (page === 'privacy') {
        d.rect(16, content.top, bounds.w - 32, 144, '#204c3f', 8, '#66927b');
        for (const [i, label] of ['身份由登录凭证确认。', '同桌可见预设头像、昵称和公开游戏 ID。', '战绩仅向本人和有权限的牌友展示。', '反馈由服务端保存，可用于处理问题。'].entries()) {
          d.text(label, 30, content.top + 20 + i * 34, 15, ink.cream, 'left', 400, bounds.w - 60);
        }
        d.button({ x: 16, y: content.top + 162, w: bounds.w - 32, h: 46 }, '咨询账号处理', () => navigate('feedback', true));
        if (quit) d.text('退出会断开牌桌，按房间规则保留座位。', 18, bounds.bottom - 80, 14, ink.muted);
        const label = network.loggingOut ? '正在退出…' : quit ? '确认退出登录' : '退出登录';
        d.button({ x: 16, y: bounds.bottom - 54, w: bounds.w - 32, h: 50 }, label,
          ready ? () => { if (quit) network.logout(); else { quit = true; repaint(); } } : undefined,
          { style: 'win', icon: 'log-out' });
      } else if (page === 'history') {
        const max = historyScreen(d, content, {
          mode, data: historyData, offset: rules ? 0 : offset, busy: Boolean(historyRequest), error: historyError,
          select: next => {
            if (mode === next) return;
            mode = next;
            offset = 0;
            historyData = undefined;
            loadHistory();
          },
          detail: id => openRecord(id), retry: () => loadHistory(), more: () => loadHistory(true),
        });
        if (!rules) maxOffset = max;
      } else if (page === 'record' || page === 'match') {
        const screen = page;
        if (screen === 'record' && record) {
          const data = archivedSnapshot(record);
          const max = settlement(d, content, data, rules ? 0 : offset, undefined, {
            archive: true, share: () => shareRound(data), match: () => openMatch(record!.record.matchId, 'record'),
          });
          if (!rules) maxOffset = max;
        } else if (screen === 'match' && match) {
          const data = match.match;
          const max = matchScreen(d, content, data, match.rounds, rules ? 0 : offset, {
            detail: id => openRecord(id, 'match'), share: () => sharePreview(['陕西麻将 · 西安推倒胡', `已结算 ${data.completed} 局`]),
          });
          if (!rules) maxOffset = max;
        } else {
          d.text(detailError ?? '正在加载…', bounds.w / 2, content.top + 100, 16, ink.muted, 'center');
          if (detailError) d.button({ x: 16, y: content.top + 126, w: bounds.w - 32, h: 46 }, '重试加载', () => loadDetail(screen));
        }
      }
    } else if (!s) {
      header(d, bounds, '', '', undefined, toggleRules);
      home(d, bounds, {
        ready, hasRoom: Boolean(network.session), starting: Boolean(network.entry), domainRejected: connectionStopped === 'domain',
        loginError: network.loginError, takingOver: network.takingOver,
        retry: () => { connectionStopped = undefined; network.retry(); }, takeOver: () => network.takeOver(),
        profile: network.profile, table: snapshot,
        account: () => navigate('account'), settings: () => navigate('settings'), history: () => openHistory(false),
        practice: () => openRoom('practice'), create: () => { roomDraft = { rounds: 4, hints: false }; navigate('create'); },
        join: () => platform.inputRoom('', code => enterRoom(code), repaint),
        watch: () => offeredRoom ? enterRoom(offeredRoom, 'watch') : platform.inputRoom('', code => enterRoom(code, 'watch'), repaint),
        offeredRoom,
        resume: () => { homeVisible = false; network.resume(); repaint(); },
      });
    } else {
      const watching = s.you === null;
      const title = watching ? (s.stage === 'result' ? '观战结算' : '好友房观战')
        : s.stage === 'result' ? '本局结算' : s.mode === 'practice' ? '人机练习' : '好友房';
      const detail = watching ? `${s.code} · ${s.queued ? `排队第 ${s.queuePosition} 位` : '仅看'}`
        : s.stage === 'lobby' ? '西安推倒胡' : `第 ${s.round} 局${s.mode === 'friends' ? `  ·  ${s.code}` : ''}`;
      const leaveLabel = s.mode === 'friends' ? watching ? '退出观战' : '离桌' : '结束练习';
      header(d, bounds, title, detail, back, toggleRules, leaveLabel, ready ? () => {
        if (s.mode === 'friends' && s.stage === 'playing' && !watching) {
          confirmingLeave = true;
          repaint();
        } else confirmAction(leaveLabel, ['离开后会清除本桌的座位或观战身份。'], '确认离开', leave, true);
      } : undefined);
      const content = { ...bounds, top: bounds.top + 59 };
      if (s.stage === 'lobby') {
        lobby(d, content, s, {
          ready: ready && s.you !== null ? () => network.act({ type: 'ready', id: key(), round: s.round, value: !s.players[s.you!].ready }) : undefined,
          share: () => platform.share(s.code),
          copy: () => void copy(s.code, '房号已复制'),
          now: now + network.serverOffset, player: inspectPlayer,
          manage: ready && !watching && s.host === s.you ? () => manage(s) : undefined,
        });
      } else if (s.stage === 'playing') {
        let tableTop = content.top;
        if (s.vote) {
          voteStrip(d, content, s, now + network.serverOffset, value => network.act({ type: 'vote', id: key(), round: s.round, voteId: s.vote!.id, value }), !ready);
          tableTop += 58;
        } else if (!watching) {
          const trustee = s.players[s.you!].trustee === true;
          d.button({ x: 16, y: tableTop, w: 46, h: 44 }, '', () => navigate('settings'), { icon: 'settings' });
          d.button({ x: 70, y: tableTop, w: 107, h: 44 }, trustee ? '取消托管' : '托管',
            ready ? () => network.act({ type: 'trustee', value: !trustee, id: key(), round: s.round }) : undefined, { compact: true });
          if (s.mode === 'friends') d.button({ x: 185, y: tableTop, w: 68, h: 44 }, '', ready ? () => openChat(s) : undefined, { icon: 'message-square' });
          if (s.mode === 'friends') d.button({ x: bounds.w - 109, y: tableTop, w: 93, h: 44 }, '发起解散',
            ready ? () => manage(s) : undefined, { compact: true });
          tableTop += 51;
        }
        gameTable(d, {
          snapshot: s, width: bounds.w, top: tableTop, bottom: bounds.bottom,
          remaining: deadline === undefined ? undefined : Math.max(0, deadline - now),
          selected, busy: !ready, settings, onPlayer: inspectPlayer, now, notice, chat: chat?.label,
          onTile: (index, tile) => tileTap(s, index, tile), onAction: action => act(s, action),
        });
      } else if (s.match && matchInRoom) {
        d.button({ x: bounds.w - 128, y: content.top, w: 110, h: 44 }, '本局明细',
          () => { matchInRoom = false; offset = 0; repaint(); }, { compact: true });
        const max = matchScreen(d, content, s.match, [], rules ? 0 : offset, {
          detail: id => openRecord(id), share: () => sharePreview(['陕西麻将 · 西安推倒胡', `已结算 ${s.match!.completed} 局`]),
          restart: ready && s.you !== null ? () => { back(); openRoom(s.mode, s.rules); } : undefined,
        });
        if (!rules) maxOffset = max;
      } else {
        const canRepeat = ready && !s.finished && s.you !== null && s.players.every(player => player.occupied);
        const settlementBounds = { ...content };
        if (s.vote) {
          voteStrip(d, content, s, now + network.serverOffset, value => network.act({ type: 'vote', id: key(), round: s.round, voteId: s.vote!.id, value }), !ready);
          settlementBounds.top += 58;
        } else if (s.mode === 'friends' && !watching && !s.finished) {
          d.button({ x: bounds.w - 109, y: content.top, w: 93, h: 44 }, '发起解散',
            ready ? () => manage(s) : undefined, { compact: true });
        }
        const limit = settlement(d, settlementBounds, s, rules ? 0 : offset,
          s.finished ? back : canRepeat ? () => network.act({ type: 'again', id: key(), round: s.round, value: !s.players[s.you!].rematch }) : undefined, {
            match: s.match ? () => { matchInRoom = true; offset = 0; repaint(); } :
              s.recordId && s.instanceId && s.resultYou != null ? () => openMatch(s.instanceId!) : undefined,
            share: () => shareRound(s),
          });
        if (!rules) maxOffset = limit;
      }
      if (watching && !s.finished) {
        const request = () => network.act({ type: 'queue', id: key(), round: s.round, value: !s.queued });
        d.button({ x: 16, y: bounds.bottom - 54, w: bounds.w - 32, h: 50 }, s.queued ? '取消排队' : '申请补位',
          ready ? () => {
            if (s.queued) request();
            else confirmAction('申请补位', ['接手当前手牌，本局整局得失归你。'], '加入队列', request);
          } : undefined, { style: 'gold' });
      }
    }
    if (showConnection || connectionStopped === 'replaced') {
      const canRetry = Boolean(network.loginError) || connectionStopped === 'replaced' || connectionStopped === 'domain';
      const label = connectionStopped === 'domain' ? '域名校验失败' : canRetry ? '重新连接' : '正在重连…';
      d.button({ x: (vp.width - 126) / 2, y: bounds.top + 48, w: 126, h: 33 }, label,
        canRetry ? () => { connectionStopped = undefined; network.retry(); repaint(); } : undefined, { compact: true });
    }
    if (rules) maxOffset = rulesSheet(d, vp, offset, toggleRules);
    if (confirmingLeave) leaveDialog(d, vp, ready ? leave : undefined, () => { confirmingLeave = false; repaint(); });
    if (modal) confirmPanel(d, vp, modal.title, modal.words, modal.buttons);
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
    if (modal || confirmingLeave || (!rules && page !== 'history' && page !== 'record' && page !== 'match' &&
      (homeVisible || snapshot?.stage !== 'result'))) return;
    offset = Math.min(maxOffset, Math.max(0, offset + delta));
    repaint();
  });
  platform.onResize(repaint);
  platform.onShow(code => {
    visible = true;
    if (code && /^\d{6}$/.test(code)) invite = code;
    network.start();
    changed();
  });
  platform.onHide(() => {
    visible = false;
    notice = undefined;
    chat = undefined;
    selected = -1;
    platform.stopSound();
    network.stop();
  });
  setInterval(() => {
    if (!visible) return;
    const now = Date.now();
    const next = deadline === undefined ? undefined : Math.max(0, Math.ceil((deadline - now) / 1000));
    if (next !== seconds) {
      seconds = next;
      if (settings.sound && network.token && !homeVisible && !page && next !== undefined && next >= 1 && next <= 5) {
        platform.play('fx/clock', 'effect', 0.55);
      }
      dirty = true;
    }
    if (notice && now >= notice.until) {
      notice = undefined;
      dirty = true;
    } else if (notice?.animate && now - notice.since <= 380) dirty = true;
    if (chat && now >= chat.until) {
      chat = undefined;
      dirty = true;
    }
    const serverNow = now + network.serverOffset;
    const voteLeft = snapshot?.vote ? Math.max(0, Math.ceil((snapshot.vote.until - serverNow) / 1000)) : undefined;
    const reserved = snapshot?.stage === 'lobby' ? snapshot.players.map(player =>
      player.reservedUntil ? Math.max(0, Math.ceil((player.reservedUntil - serverNow) / 1000)) : '').join(',') : undefined;
    if (voteLeft !== voteSeconds || reserved !== reserveSeconds) {
      voteSeconds = voteLeft;
      reserveSeconds = reserved;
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
