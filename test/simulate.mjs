// End-to-end checks of the Naughty Elf server (timers shrunk by NE_TIME_SCALE).
process.env.NE_TIME_SCALE = "0.06";
import http from "node:http";
import crypto from "node:crypto";
import assert from "node:assert/strict";
const { default: app } = await import("../netlify/server/index.mjs");
const srv = app;
await new Promise((r) => srv.listen(0, r));
const base = `http://127.0.0.1:${srv.address().port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (path, body, method) => {
  const r = await fetch(base + path, { method: method || (body ? "POST" : "GET"), headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...j };
};
const state = (code, tk) => api(`/api/rooms/${code}/state?token=${tk}`);
const act = (code, tk, type, extra = {}) => api(`/api/rooms/${code}/act`, { token: tk, type, ...extra });

// create + join
const c = await api("/api/rooms", { hostName: "Ada" });
assert.equal(c.status, 201);
const j = await api(`/api/rooms/${c.code}/join`, { name: "Bola" });
assert.equal(j.status, 201);
assert.equal((await api(`/api/rooms/${c.code}/join`, { name: "bola" })).status, 409, "duplicate name");
assert.equal((await act(c.code, j.token, "start")).status, 403, "only host starts");
assert.equal((await act(c.code, c.token, "start")).status, 409, "needs 4 players");
assert.equal((await act(c.code, c.token, "bots", { total: 5 })).status, 200);
let s = await state(c.code, c.token);
assert.equal(s.players.length, 5);
assert.equal((await api(`/api/rooms/${c.code}/join`, { name: "Late" })).status, 201, "can still join lobby");
assert.equal((await act(c.code, c.token, "start")).status, 200);

// privacy: my state has my role only, nobody else's, and no secrets before the end
const sa = await state(c.code, c.token), sb = await state(c.code, j.token);
const flat = JSON.stringify(sa) + JSON.stringify(sb);
assert.ok(["helper", "naughty"].includes(sa.me.role));
assert.ok(!flat.includes('"roleLine"') && sa.reveal === null, "no reveal before the end");
assert.ok(!JSON.stringify(sa.players).includes("role"), "player list carries no roles");
assert.equal(sa.commit.length, 64);
assert.equal((await api(`/api/rooms/${c.code}/join`, { name: "TooLate" })).status, 409, "no joining mid-game");

// big screen: spectator stream carries the public state only, never a role before the end
{
  const ctl = new AbortController();
  const r = await fetch(`${base}/api/rooms/${c.code}/events?screen=1`, { signal: ctl.signal });
  const reader = r.body.getReader();
  let txt = "";
  while (!txt.includes("event: state") || !txt.includes("\n\n", txt.indexOf("data:"))) { const { value } = await reader.read(); txt += new TextDecoder().decode(value); }
  ctl.abort();
  const data = JSON.parse(txt.slice(txt.indexOf("data:") + 5).split("\n")[0]);
  assert.equal(data.me.role, null, "spectator has no role");
  assert.ok(!txt.includes('"naughty"') && !txt.includes('"roleLine"'), "no roles on the big screen");
}

// play: helpers do tasks when possible, meetings, votes, until the game ends
const humansT = [{ n: "Ada", tk: c.token }, { n: "Bola", tk: j.token }];
const lateTk = (await api(`/api/rooms/${c.code}/join`, { name: "x" })); // should fail (started)
assert.equal(lateTk.status, 409);
let jammedOnce = false, tasksDone = 0, sawMeeting = false, sawVote = false, sawResult = false;
const deadline = Date.now() + 70000;
let st;
for (;;) {
  if (Date.now() > deadline) { console.log(JSON.stringify({phase:st?.phase,round:st?.round,progress:st?.progress,target:st?.target,ends:st?.phaseEndsAt-Date.now()})); process.exit(1); }
  st = await state(c.code, c.token);
  if (st.phase === "over") break;
  for (const h of humansT) {
    const me = await state(c.code, h.tk);
    if (me.phase === "work" && me.me.alive && me.me.task) {
      const t = me.me.task;
      if (me.me.role === "naughty" && Date.now() >= me.me.jamReadyAt && !jammedOnce) {
        const r = await act(c.code, h.tk, "jam");
        if (r.status === 200) jammedOnce = true;
      }
      await sleep(250);
      const r = t.kind === "wrap" ? await act(c.code, h.tk, "done", { task: t.id, ok: true }) : null;
      if (r && r.status === 200) tasksDone++;
    }
    if (me.phase === "meeting") sawMeeting = true;
    if (me.phase === "vote") {
      sawVote = true;
      if (me.me.alive && me.me.vote == null) {
        const others = me.players.filter((p) => p.alive && p.id !== me.me.id);
        await act(c.code, h.tk, "vote", { target: others[0].id });
      }
    }
    if (me.phase === "result") sawResult = true;
  }
  await sleep(60);
}
assert.ok(sawMeeting && sawVote && sawResult, "meeting, vote and result phases ran");
assert.ok(["helpers", "naughty"].includes(st.winner));

// fairness: the committed hash matches the revealed salt + roles, and nobody could have changed them
const rv = st.reveal;
assert.ok(rv && rv.salt && rv.roleLine);
const hash = crypto.createHash("sha256").update(`${rv.salt}:${rv.roleLine}`).digest("hex");
assert.equal(hash, st.commit, "commitment verifies");
assert.equal(rv.roles.filter((r) => r.role === "naughty").length, 1);

// host can play again and keep the room
assert.equal((await act(c.code, j.token, "again")).status, 403);
assert.equal((await act(c.code, c.token, "again")).status, 200);
assert.equal((await state(c.code, c.token)).phase, "lobby");
console.log(`Naughty Elf server checks passed (winner: ${st.winner}, tasks by humans: ${tasksDone}, jam used: ${jammedOnce}).`);
srv.close();
process.exit(0);
