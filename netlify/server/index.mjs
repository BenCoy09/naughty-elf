// Naughty Elf: a live social-deduction game for a group chat, running on Netlify Server.
//
// Somebody in Santa's workshop is sabotaging Christmas. Everyone gets a private role:
// Helper elves wrap gifts, the Naughty Elf secretly jams stations. Between rounds the
// group argues and votes someone off the floor.
//
// One long-running Node server holds every room in memory and streams a tailored view to
// each phone (Server-Sent Events). The server only ever sends a player THEIR OWN role.
// Roles are committed with SHA-256 when the game starts and revealed at the end, so every
// browser can check that the host could not have rigged who the Naughty Elf was.

import http from "node:http";
import crypto from "node:crypto";

const MAX_PLAYERS = 10;
const MIN_PLAYERS = 4;
const MAX_ROOMS = 300;
const MAX_ROUNDS = 5;
const MAX_CHAT = 40;
const ROOM_TTL_MS = 6 * 60 * 60 * 1000;
const SCALE = Number(process.env.NE_TIME_SCALE || 1); // tests shrink every timer
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const TONES = 8;
const BOT_NAMES = ["Tunde", "Ngozi", "Kemi", "Emeka", "Zainab", "Chioma", "Sade", "Femi", "Ife", "Bisi"];

const SPEEDS = {
  quick: { roles: 5000, work: 40000, discuss: 25000, vote: 15000, result: 6000 },
  normal: { roles: 6000, work: 60000, discuss: 45000, vote: 25000, result: 7000 },
};
const JAM_MS = 10000;
const JAM_COOLDOWN_MS = 20000;
const JAM_FIRST_DELAY_MS = 8000;
const JAM_PENALTY = 3;
const GIFTS_PER_HELPER = 10;

const STATIONS = [
  { id: "wrap", name: "Wrapping Bench", kind: "wrap" },
  { id: "sort", name: "Toy Sorting Belt", kind: "sort" },
  { id: "ribbon", name: "Ribbon Corner", kind: "wrap" },
];
const BINS = ["Toys", "Clothes", "Treats"];
const ITEMS = [
  ["Toy train", "Teddy bear", "Kite", "Football", "Drum", "Dolls house"],
  ["Scarf", "Socks", "Woolly hat", "Gloves", "Ankara shirt", "Slippers"],
  ["Puff-puff", "Cookies", "Candy cane", "Chin chin", "Gingerbread", "Meat pie"],
];

const rooms = new Map();
const createLog = new Map();

// ---------- helpers ----------
const now = () => Date.now();
const token = () => crypto.randomBytes(18).toString("base64url");
const pid = () => crypto.randomBytes(5).toString("hex");
const rnd = (n) => crypto.randomInt(n);
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
const fail = (status, message) => Object.assign(new Error(message), { status });
const sleepless = (ms) => Math.max(50, Math.round(ms * SCALE));
const dur = (room, k) => sleepless(SPEEDS[room.speed][k]);

function shuffle(a) {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const pick = (a) => a[rnd(a.length)];

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "content-length": Buffer.byteLength(data) });
  res.end(data);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 8 * 1024) { reject(fail(413, "Request too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { reject(fail(400, "Invalid JSON")); }
    });
    req.on("error", reject);
  });
}
const clientIp = (req) => String(req.headers["x-nf-client-connection-ip"] || req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();

function newCode() {
  for (;;) {
    let c = "";
    for (let i = 0; i < 5; i++) c += CODE_CHARS[rnd(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}

// ---------- rooms ----------
function addPlayer(room, name, bot = false) {
  const p = { id: pid(), token: bot ? null : token(), name, tone: room.players.size % TONES, bot, online: 0, alive: true, role: null, station: null, task: null, lastDone: 0, jamReadyAt: 0, meetings: 1, vote: null, botNext: 0, botVoteAt: 0 };
  room.players.set(p.id, p);
  return p;
}
const humans = (room) => [...room.players.values()].filter((p) => !p.bot);
const alive = (room) => [...room.players.values()].filter((p) => p.alive);
const byToken = (room, t) => (t ? humans(room).find((p) => p.token === t) : null);
const roomOr404 = (code) => {
  const room = rooms.get(String(code || "").toUpperCase());
  if (!room) throw fail(404, "That game isn't here. It may have ended. Start a new one.");
  room.touched = now();
  return room;
};
function say(room, text) {
  room.log.push({ at: now(), text });
  if (room.log.length > 14) room.log.shift();
}

function stationList(room) {
  const n = alive(room).length;
  return STATIONS.slice(0, n >= 6 ? 3 : 2);
}

function newTask(room, p) {
  const st = STATIONS.find((s) => s.id === p.station);
  if (!st) return null;
  const id = pid();
  if (st.kind === "sort") {
    const picks = [];
    const answer = [];
    for (let i = 0; i < 4; i++) {
      const bin = rnd(3);
      let item;
      do item = pick(ITEMS[bin]); while (picks.includes(item));
      picks.push(item);
      answer.push(bin);
    }
    return { id, kind: "sort", spec: { kind: "sort", items: picks, bins: BINS }, answer, issuedAt: now() };
  }
  return { id, kind: "wrap", spec: { kind: "wrap", zone: 0.3 + rnd(40) / 100, width: 0.2, speed: 0.9 + rnd(8) / 10 }, answer: null, issuedAt: now() };
}

// ---------- game flow ----------
function startGame(room) {
  const all = [...room.players.values()];
  if (all.length < MIN_PLAYERS) throw fail(409, `You need at least ${MIN_PLAYERS} elves. Add bots to fill the workshop.`);
  const naughtyCount = all.length >= 8 ? 2 : 1;
  const order = shuffle(all);
  order.forEach((p, i) => { p.role = i < naughtyCount ? "naughty" : "helper"; p.alive = true; p.meetings = 1; p.vote = null; p.task = null; });
  room.salt = crypto.randomBytes(16).toString("hex");
  room.roleLine = all.map((p) => `${p.id}:${p.role === "naughty" ? "n" : "h"}`).join(",");
  room.commit = crypto.createHash("sha256").update(`${room.salt}:${room.roleLine}`).digest("hex");
  room.target = (all.length - naughtyCount) * GIFTS_PER_HELPER;
  room.progress = 0;
  room.round = 0;
  room.jams = [];
  room.log = [];
  room.chat = [];
  room.winner = null;
  room.reason = "";
  room.pending = null;
  room.result = null;
  room.meeting = null;
  room.phase = "roles";
  room.phaseEndsAt = now() + dur(room, "roles");
  say(room, "Santa's workshop is open. One of you is a Naughty Elf.");
}

function startWork(room) {
  room.round++;
  room.phase = "work";
  room.phaseEndsAt = now() + dur(room, "work");
  room.meeting = null;
  room.result = null;
  room.stationJam = {};
  const sts = stationList(room);
  const live = shuffle(alive(room));
  live.forEach((p, i) => {
    p.station = sts[i % sts.length].id;
    p.vote = null;
    p.jamReadyAt = now() + sleepless(JAM_FIRST_DELAY_MS);
    p.lastDone = 0;
    p.botNext = now() + sleepless(3000 + rnd(5000));
    p.task = p.bot ? null : newTask(room, p);
  });
  for (const p of room.players.values()) if (!p.alive) { p.station = null; p.task = null; }
  say(room, `Round ${room.round}: the shift begins.`);
}

function startMeeting(room, callerId) {
  room.phase = "meeting";
  room.phaseEndsAt = now() + dur(room, "discuss");
  const caller = callerId ? room.players.get(callerId) : null;
  room.meeting = { caller: caller ? caller.name : null };
  for (const p of room.players.values()) p.task = null;
  say(room, caller ? `${caller.name} called an emergency meeting.` : "The shift is over. Time to talk.");
  scheduleBotChat(room);
}

function startVote(room) {
  room.phase = "vote";
  room.phaseEndsAt = now() + dur(room, "vote");
  const span = room.phaseEndsAt - now();
  for (const p of alive(room)) {
    p.vote = null;
    p.botVoteAt = p.bot ? now() + Math.round(span * (0.15 + rnd(65) / 100)) : 0;
  }
  say(room, "Voting is open. Pick who leaves the workshop, or skip.");
}

function suspicion(room, selfId) {
  const w = new Map();
  for (const j of room.jams) for (const m of j.members) if (m.id !== selfId) w.set(m.id, (w.get(m.id) || 0) + 2);
  return w;
}

function botChoose(room, bot) {
  const others = alive(room).filter((p) => p.id !== bot.id);
  if (!others.length) return "skip";
  if (bot.role === "naughty") {
    const pool = others.filter((p) => p.role !== "naughty");
    if (!pool.length || rnd(100) < 10) return "skip";
    const w = suspicion(room, bot.id);
    return weighted(pool, (p) => 1 + (w.get(p.id) || 0)).id;
  }
  if (rnd(100) < 12) return "skip";
  const w = suspicion(room, bot.id);
  return weighted(others, (p) => 1 + (w.get(p.id) || 0) * 2).id;
}
function weighted(list, f) {
  const ws = list.map(f);
  let r = rnd(Math.max(1, Math.round(ws.reduce((a, b) => a + b, 0) * 10))) / 10;
  for (let i = 0; i < list.length; i++) { r -= ws[i]; if (r < 0) return list[i]; }
  return list[list.length - 1];
}

function scheduleBotChat(room) {
  room.botChat = [];
  const span = room.phaseEndsAt - now();
  const bots = alive(room).filter((p) => p.bot);
  const jam = [...room.jams].reverse().find((j) => j.round === room.round);
  const lines = shuffle(bots).slice(0, 3).map((b) => {
    let text;
    const others = alive(room).filter((p) => p.id !== b.id);
    if (jam) {
      const near = jam.members.filter((m) => m.id !== b.id);
      const suspect = near.length ? pick(near) : pick(others);
      if (b.role === "naughty") text = rnd(2) ? `${suspect.name} was right at the ${jam.stationName}. Just saying.` : "I was working the whole shift. Check the ones near the jam.";
      else if (jam.members.some((m) => m.id === b.id)) text = `I was at the ${jam.stationName}. It wasn't me, I swear.`;
      else text = `Somebody jammed the ${jam.stationName}. ${suspect.name}, you were there. Explain.`;
    } else {
      const s = pick(others);
      text = b.role === "naughty" ? `Quiet round. I'd watch ${s.name}, they've been too calm.` : "No jams this round. Either the elf is waiting or someone here is smiling too much.";
    }
    return { at: now() + Math.round(span * (0.1 + rnd(65) / 100)), id: b.id, text };
  });
  room.botChat = lines;
}

function checkWin(room) {
  const live = alive(room);
  const naughty = live.filter((p) => p.role === "naughty").length;
  const helpers = live.length - naughty;
  if (naughty === 0) return { winner: "helpers", reason: "Every Naughty Elf was voted out." };
  if (room.progress >= room.target) return { winner: "helpers", reason: "The workshop finished every gift in time." };
  if (naughty >= helpers) return { winner: "naughty", reason: "The Naughty Elves outnumber the helpers." };
  return null;
}

function finish(room, winner, reason) {
  room.phase = "over";
  room.winner = winner;
  room.reason = reason;
  room.phaseEndsAt = 0;
  for (const p of room.players.values()) p.task = null;
  say(room, winner === "helpers" ? "Christmas is saved." : "Christmas is spoiled.");
}

function resolveVote(room) {
  const tally = new Map();
  let skips = 0;
  for (const p of alive(room)) {
    if (p.vote === "skip" || p.vote == null) skips++;
    else tally.set(p.vote, (tally.get(p.vote) || 0) + 1);
  }
  let top = null, topN = 0, tie = false;
  for (const [id, n] of tally) {
    if (n > topN) { top = id; topN = n; tie = false; }
    else if (n === topN) tie = true;
  }
  if (topN <= skips || tie) top = null;
  const counts = [...tally].map(([id, n]) => ({ id, name: room.players.get(id)?.name, n })).sort((a, b) => b.n - a.n);
  let ejected = null;
  if (top) {
    const p = room.players.get(top);
    p.alive = false;
    ejected = { id: p.id, name: p.name, role: p.role };
    say(room, `${p.name} was voted out. They were ${p.role === "naughty" ? "a Naughty Elf" : "a Helper"}.`);
  } else {
    say(room, "Nobody was voted out.");
  }
  room.result = { ejected, counts, skips };
  room.phase = "result";
  room.phaseEndsAt = now() + dur(room, "result");
  room.pending = checkWin(room);
  if (!room.pending && room.round >= MAX_ROUNDS) {
    room.pending = room.progress >= room.target
      ? { winner: "helpers", reason: "The workshop finished in time." }
      : { winner: "naughty", reason: "Time ran out before the gifts were done." };
  }
}

// bots, timers, phase changes
function tick(room) {
  const t = now();
  let changed = false;
  if (room.phase === "roles" && t >= room.phaseEndsAt) { startWork(room); changed = true; }
  else if (room.phase === "work") {
    for (const b of alive(room).filter((p) => p.bot)) {
      if (t < b.botNext) continue;
      b.botNext = t + sleepless(6000 + rnd(6000));
      const jammed = (room.stationJam?.[b.station] || 0) > t;
      if (b.role === "naughty") {
        if (t >= b.jamReadyAt && rnd(100) < 45) { doJam(room, b); changed = true; }
      } else if (!jammed) {
        room.progress = Math.min(room.target, room.progress + 1);
        changed = true;
      }
    }
    const w = checkWin(room);
    if (w && w.winner === "helpers") { finish(room, w.winner, w.reason); changed = true; }
    else if (t >= room.phaseEndsAt) { startMeeting(room, null); changed = true; }
  } else if (room.phase === "meeting") {
    for (const line of room.botChat || []) {
      if (!line.done && t >= line.at) { line.done = true; const b = room.players.get(line.id); if (b && b.alive) pushChat(room, b, line.text); changed = true; }
    }
    if (t >= room.phaseEndsAt) { startVote(room); changed = true; }
  } else if (room.phase === "vote") {
    for (const b of alive(room).filter((p) => p.bot && p.vote == null)) {
      if (t >= b.botVoteAt) { b.vote = botChoose(room, b); changed = true; }
    }
    if (t >= room.phaseEndsAt || alive(room).every((p) => p.vote != null)) { resolveVote(room); changed = true; }
  } else if (room.phase === "result" && t >= room.phaseEndsAt) {
    if (room.pending) finish(room, room.pending.winner, room.pending.reason);
    else startWork(room);
    changed = true;
  }
  return changed;
}

function pushChat(room, p, text) {
  room.chat.push({ id: p.id, name: p.name, text, at: now() });
  if (room.chat.length > MAX_CHAT) room.chat.shift();
}

function doJam(room, p) {
  const st = STATIONS.find((s) => s.id === p.station);
  room.stationJam[st.id] = now() + sleepless(JAM_MS);
  p.jamReadyAt = now() + sleepless(JAM_COOLDOWN_MS);
  room.progress = Math.max(0, room.progress - JAM_PENALTY);
  const members = alive(room).filter((x) => x.station === st.id).map((x) => ({ id: x.id, name: x.name }));
  room.jams.push({ round: room.round, stationId: st.id, stationName: st.name, members });
  say(room, `${st.name} jammed! ${JAM_PENALTY} gifts spoiled.`);
}

// ---------- state per player ----------
function stateFor(room, me) {
  const t = now();
  const sts = room.phase === "lobby" ? [] : stationList(room);
  const state = {
    code: room.code,
    name: room.name,
    phase: room.phase,
    speed: room.speed,
    round: room.round,
    maxRounds: MAX_ROUNDS,
    now: t,
    phaseEndsAt: room.phaseEndsAt,
    progress: room.progress,
    target: room.target,
    commit: room.commit || "",
    players: [...room.players.values()].map((p) => ({ id: p.id, name: p.name, tone: p.tone, bot: p.bot, alive: p.alive, online: p.bot || p.online > 0, isHost: p.id === room.hostId, station: room.phase === "lobby" ? null : p.station })),
    stations: sts.map((s) => ({ id: s.id, name: s.name, kind: s.kind, jammedUntil: room.stationJam?.[s.id] || 0 })),
    jams: room.jams,
    log: room.log,
    chat: room.chat,
    meeting: room.meeting,
    votes: room.phase === "vote" ? alive(room).filter((p) => p.vote != null).map((p) => p.id) : [],
    result: room.phase === "result" || room.phase === "over" ? room.result : null,
    winner: room.winner,
    reason: room.reason,
    me: {
      id: me.id,
      isHost: me.id === room.hostId,
      alive: me.alive,
      role: room.phase === "lobby" ? null : me.role,
      mates: me.role === "naughty" && room.phase !== "lobby" ? [...room.players.values()].filter((p) => p.role === "naughty" && p.id !== me.id).map((p) => ({ id: p.id, name: p.name })) : [],
      station: me.station,
      task: me.task && room.phase === "work" ? { id: me.task.id, ...me.task.spec } : null,
      jamReadyAt: me.role === "naughty" ? me.jamReadyAt : 0,
      meetings: me.meetings,
      vote: me.vote,
    },
    reveal: null,
  };
  if (room.phase === "over") {
    state.reveal = { salt: room.salt, roleLine: room.roleLine, roles: [...room.players.values()].map((p) => ({ id: p.id, role: p.role })) };
  }
  return state;
}

// A big-screen spectator has no player behind it, so it gets the public state only: no roles until the end.
const SPECTATOR = { id: "", alive: false, role: null, station: null, task: null, jamReadyAt: 0, meetings: 0, vote: null };

function broadcast(room) {
  for (const c of room.clients) {
    const me = c.pid ? room.players.get(c.pid) : SPECTATOR;
    if (!me) continue;
    try { c.res.write(`event: state\ndata: ${JSON.stringify(stateFor(room, me))}\n\n`); } catch { /* closed */ }
  }
}

// ---------- actions ----------
function act(room, me, body) {
  const host = () => { if (me.id !== room.hostId) throw fail(403, "Only the host can do that."); };
  const type = String(body.type || "");
  switch (type) {
    case "bots": {
      host();
      if (room.phase !== "lobby") throw fail(409, "Bots can only join in the lobby.");
      const want = Math.max(0, Math.min(MAX_PLAYERS, Number(body.total) || 0));
      while (room.players.size < want) {
        const used = new Set([...room.players.values()].map((p) => p.name));
        const free = BOT_NAMES.filter((n) => !used.has(n));
        if (!free.length) break;
        addPlayer(room, pick(free), true);
      }
      return {};
    }
    case "removebots": {
      host();
      if (room.phase !== "lobby") throw fail(409, "Bots can only be removed in the lobby.");
      for (const [id, p] of room.players) if (p.bot) room.players.delete(id);
      return {};
    }
    case "kick": {
      host();
      if (room.phase !== "lobby") throw fail(409, "You can only remove people in the lobby.");
      const p = room.players.get(body.id);
      if (!p || p.id === room.hostId) throw fail(400, "Can't remove that player.");
      room.players.delete(p.id);
      for (const c of [...room.clients]) if (c.pid === p.id) { try { c.res.end(); } catch { /* */ } room.clients.delete(c); }
      return {};
    }
    case "speed": {
      host();
      if (room.phase !== "lobby") throw fail(409, "Change the speed in the lobby.");
      room.speed = body.value === "normal" ? "normal" : "quick";
      return {};
    }
    case "start": {
      host();
      if (room.phase !== "lobby") throw fail(409, "The game already started.");
      startGame(room);
      return {};
    }
    case "again": {
      host();
      if (room.phase !== "over") throw fail(409, "The game isn't over yet.");
      room.phase = "lobby";
      room.winner = null; room.result = null; room.jams = []; room.log = []; room.chat = []; room.commit = ""; room.round = 0; room.progress = 0;
      for (const p of room.players.values()) { p.role = null; p.alive = true; p.station = null; p.task = null; p.vote = null; }
      return {};
    }
    case "done": {
      if (room.phase !== "work") throw fail(409, "No shift is running.");
      if (!me.alive || !me.task) throw fail(409, "You're not on a task.");
      const tk = me.task;
      if (tk.id !== body.task) throw fail(409, "That task has changed.");
      if (room.stationJam?.[me.station] > now()) throw fail(409, "Your station is jammed. Wait for it to clear.");
      const minMs = tk.kind === "sort" ? 2200 : 1200;
      if (now() - tk.issuedAt < minMs * Math.min(1, Math.max(0.05, SCALE * 4))) throw fail(429, "Too fast. Take your time.");
      if (tk.kind === "sort") {
        const picks = Array.isArray(body.picks) ? body.picks : [];
        if (picks.length !== tk.answer.length || picks.some((v, i) => v !== tk.answer[i])) throw fail(422, "Some gifts went in the wrong box. Try again.");
      } else if (!body.ok) {
        throw fail(422, "Missed the ribbon. Try again.");
      }
      if (me.role === "helper") room.progress = Math.min(room.target, room.progress + 1);
      me.task = newTask(room, me);
      const w = checkWin(room);
      if (w && w.winner === "helpers") finish(room, w.winner, w.reason);
      return {};
    }
    case "jam": {
      if (room.phase !== "work") throw fail(409, "You can only jam during a shift.");
      if (!me.alive || me.role !== "naughty") throw fail(403, "Only the Naughty Elf can do that.");
      if (now() < me.jamReadyAt) throw fail(429, "Your jam isn't ready yet.");
      doJam(room, me);
      return {};
    }
    case "meeting": {
      if (room.phase !== "work") throw fail(409, "You can only call a meeting during a shift.");
      if (!me.alive) throw fail(403, "Ghosts can't call meetings.");
      if (me.meetings < 1) throw fail(409, "You already used your emergency meeting.");
      me.meetings--;
      startMeeting(room, me.id);
      return {};
    }
    case "vote": {
      if (room.phase !== "vote") throw fail(409, "Voting isn't open.");
      if (!me.alive) throw fail(403, "Ghosts can't vote.");
      const target = body.target === "skip" ? "skip" : body.target;
      if (target !== "skip") {
        const p = room.players.get(target);
        if (!p || !p.alive || p.id === me.id) throw fail(400, "Pick someone else still in the workshop.");
      }
      me.vote = target;
      return {};
    }
    case "chat": {
      if (!["meeting", "vote", "result"].includes(room.phase)) throw fail(409, "Chat opens during meetings.");
      if (!me.alive) throw fail(403, "Ghosts can't chat.");
      const text = clean(body.text, 140);
      if (!text) throw fail(400, "Write something first.");
      if (now() - (me.lastChat || 0) < 700) throw fail(429, "Slow down a little.");
      me.lastChat = now();
      pushChat(room, me, text);
      return {};
    }
    default:
      throw fail(400, "Unknown action.");
  }
}

// ---------- routes ----------
async function route(req, res, url) {
  const parts = url.pathname.split("/").filter(Boolean);
  const method = req.method;
  if (url.pathname === "/api/health") return json(res, 200, { ok: true, rooms: rooms.size });
  if (parts[0] !== "api" || parts[1] !== "rooms") return json(res, 404, { error: "Not found" });

  if (parts.length === 2 && method === "POST") {
    const body = await readBody(req);
    const ip = clientIp(req);
    const recent = (createLog.get(ip) || []).filter((t) => now() - t < 3600e3);
    if (recent.length >= 20) throw fail(429, "Too many games from this connection. Try again later.");
    if (rooms.size >= MAX_ROOMS) throw fail(503, "The server is full right now. Try again soon.");
    const hostName = clean(body.hostName, 20);
    if (!hostName) throw fail(400, "Add your name first.");
    recent.push(now());
    createLog.set(ip, recent);
    const room = {
      code: newCode(), name: clean(body.name, 32) || `${hostName}'s Workshop`, phase: "lobby", speed: body.speed === "normal" ? "normal" : "quick",
      hostId: "", players: new Map(), clients: new Set(), touched: now(), phaseEndsAt: 0, round: 0, progress: 0, target: 0,
      jams: [], log: [], chat: [], stationJam: {}, commit: "", salt: "", roleLine: "", winner: null, reason: "", pending: null, result: null, meeting: null, botChat: [],
    };
    const host = addPlayer(room, hostName);
    room.hostId = host.id;
    rooms.set(room.code, room);
    return json(res, 201, { code: room.code, id: host.id, token: host.token });
  }

  const room = roomOr404(parts[2]);
  const action = parts[3];

  if (action === "peek" && method === "GET") {
    const host = room.players.get(room.hostId);
    return json(res, 200, { name: room.name, host: host ? host.name : "", phase: room.phase, count: room.players.size, max: MAX_PLAYERS });
  }

  if (action === "join" && method === "POST") {
    const body = await readBody(req);
    if (room.phase !== "lobby") throw fail(409, "That game already started. Ask the host to start another one.");
    if (room.players.size >= MAX_PLAYERS) throw fail(409, "This workshop is full.");
    const name = clean(body.name, 20);
    if (!name) throw fail(400, "Add your name first.");
    if ([...room.players.values()].some((p) => p.name.toLowerCase() === name.toLowerCase())) throw fail(409, "Someone already has that name. Add an initial.");
    const p = addPlayer(room, name);
    broadcast(room);
    return json(res, 201, { id: p.id, token: p.token });
  }

  if (action === "events" && method === "GET" && url.searchParams.get("screen") === "1") {
    if ([...room.clients].filter((c) => !c.pid).length >= 6) throw fail(429, "Too many big screens are open for this game.");
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    res.write("retry: 2000\n\n");
    const client = { res, pid: "" };
    room.clients.add(client);
    res.write(`event: state\ndata: ${JSON.stringify(stateFor(room, SPECTATOR))}\n\n`);
    const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch { /* closed */ } }, 15000);
    req.on("close", () => { clearInterval(ping); room.clients.delete(client); });
    return;
  }

  if (action === "events" && method === "GET") {
    const me = byToken(room, url.searchParams.get("token"));
    if (!me) throw fail(401, "You're not in this game. Open the invite link again to join.");
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    res.write("retry: 2000\n\n");
    const client = { res, pid: me.id };
    room.clients.add(client);
    me.online++;
    res.write(`event: state\ndata: ${JSON.stringify(stateFor(room, me))}\n\n`);
    broadcast(room);
    const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch { /* closed */ } }, 15000);
    req.on("close", () => {
      clearInterval(ping);
      room.clients.delete(client);
      me.online = Math.max(0, me.online - 1);
      if (rooms.has(room.code)) broadcast(room);
    });
    return;
  }

  if (action === "state" && method === "GET") {
    const me = byToken(room, url.searchParams.get("token"));
    if (!me) throw fail(401, "You're not in this game. Open the invite link again to join.");
    return json(res, 200, stateFor(room, me));
  }

  if (action === "act" && method === "POST") {
    const body = await readBody(req);
    const me = byToken(room, body.token);
    if (!me) throw fail(401, "You're not in this game. Open the invite link again to join.");
    const out = act(room, me, body);
    broadcast(room);
    return json(res, 200, out || {});
  }

  throw fail(404, "Not found");
}

const server = http.createServer(async (req, res) => {
  try {
    await route(req, res, new URL(req.url, "http://localhost"));
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) json(res, status, { error: status === 500 ? "Something went wrong." : err.message });
    else res.end();
  }
});

setInterval(() => {
  for (const room of rooms.values()) {
    if (room.phase !== "lobby" && room.phase !== "over" && tick(room)) broadcast(room);
  }
}, 250).unref();

setInterval(() => {
  const cutoff = now() - ROOM_TTL_MS;
  for (const [code, room] of rooms) if (room.touched < cutoff && room.clients.size === 0) rooms.delete(code);
  for (const [ip, list] of createLog) {
    const fresh = list.filter((t) => now() - t < 3600e3);
    if (fresh.length) createLog.set(ip, fresh); else createLog.delete(ip);
  }
}, 10 * 60 * 1000).unref();

export default server;
