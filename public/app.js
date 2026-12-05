// Naughty Elf client: plain ES modules, no build step.
// replaceChildren would print "false" and "null" as text, so drop empty values first.
const _rc = Element.prototype.replaceChildren;
Element.prototype.replaceChildren = function (...kids) { return _rc.apply(this, kids.flat(Infinity).filter((k) => k != null && k !== false)); };

const app = document.getElementById("app");
const S = { code: null, st: null, session: null, es: null, view: null, skew: 0 };

// ---------- tiny helpers ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const clock = () => Date.now() + S.skew;
let toastT;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove("on"), 2600);
}
async function api(path, body) {
  const res = await fetch(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
  return data;
}
const act = async (type, extra = {}) => {
  try { return await api(`/api/rooms/${S.code}/act`, { token: S.session.token, type, ...extra }); }
  catch (e) { toast(e.message); throw e; }
};
const store = {
  get(code) { try { return JSON.parse(localStorage.getItem("ne.sessions") || "{}")[code] || null; } catch { return null; } },
  set(code, v) { try { const all = JSON.parse(localStorage.getItem("ne.sessions") || "{}"); all[code] = v; localStorage.setItem("ne.sessions", JSON.stringify(all)); } catch { /* storage blocked */ } },
  name() { try { return localStorage.getItem("ne.name") || ""; } catch { return ""; } },
  setName(n) { try { localStorage.setItem("ne.name", n); } catch { /* ignore */ } },
};
const copy = async (text, msg) => {
  try { await navigator.clipboard.writeText(text); toast(msg || "Copied"); } catch { toast("Press and hold the link to copy it"); }
};
const vibrate = (p) => { try { navigator.vibrate?.(p); } catch { /* unsupported */ } };

const hat = (cls = "hat") => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 64 64"); s.setAttribute("class", cls); s.setAttribute("aria-hidden", "true");
  s.innerHTML = '<path d="M12 46 L34 8 Q41 24 52 46 Z" fill="#E5383B"/><path d="M26 22 Q38 26 46 36" stroke="#B92427" stroke-width="3" fill="none"/><rect x="9" y="43" width="46" height="10" rx="5" fill="#F6EBD9"/><circle class="pom" cx="35" cy="9" r="6" fill="#F6EBD9"/>';
  return s;
};
const avatar = (p, size = "") => h("span", { class: `avatar ${size} t${p.tone % 8} ${p.alive === false ? "out" : ""}`, title: p.name }, Array.from(p.name)[0]?.toUpperCase() || "?");
const find = (id) => S.st?.players.find((p) => p.id === id);
const fmt = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

// ---------- shell + routing ----------
const logoLink = () => h("a", { class: "wordmark", href: "/", onclick: (e) => { e.preventDefault(); go("/"); } }, hat("hat sm-hat"), "Naughty Elf");
const bar = (right) => h("div", { class: "bar" }, S.code ? h("span", { class: "wordmark" }, hat("sm-hat"), "Naughty Elf") : logoLink(), right || null);
function mount(...nodes) { app.replaceChildren(...nodes.filter(Boolean)); window.scrollTo(0, 0); }
function go(path) { history.pushState({}, "", path); start(); }
window.addEventListener("popstate", start);

function stop() {
  if (S.es) { S.es.close(); S.es = null; }
  S.view?.stop?.();
  S.view = null; S.st = null; S.code = null; S.session = null;
  document.body.classList.remove("tv");
}

async function start() {
  stop();
  const tv = location.pathname.match(/^\/tv\/([A-Za-z0-9]{4,8})\/?$/);
  if (tv) return showTv(tv[1].toUpperCase());
  const m = location.pathname.match(/^\/r\/([A-Za-z0-9]{4,8})\/?$/);
  if (!m) return showHome();
  const code = m[1].toUpperCase();
  const saved = store.get(code);
  if (saved) return connect(code, saved);
  showJoin(code);
}

function connect(code, session) {
  S.code = code; S.session = session;
  const es = new EventSource(`/api/rooms/${code}/events?token=${encodeURIComponent(session.token)}`);
  S.es = es;
  es.addEventListener("state", (e) => {
    const st = JSON.parse(e.data);
    S.skew = st.now - Date.now();
    S.st = st;
    render();
  });
  es.onerror = async () => {
    // EventSource retries by itself. If the game is gone or we were removed, say so.
    try { await api(`/api/rooms/${code}/peek`); } catch (err) { es.close(); mount(bar(), h("div", { class: "page" }, h("div", { class: "card" }, h("h2", null, "This game has ended"), h("p", { class: "muted" }, err.message), h("button", { class: "btn", onclick: () => go("/") }, "Start a new game")))); }
  };
}

// ---------- home ----------
function showHome() {
  let busy = false;
  const name = h("input", { id: "hostName", placeholder: "Your name", maxlength: 20, autocomplete: "given-name", value: store.name() });
  const create = async (solo) => {
    const n = name.value.trim();
    if (!n) { toast("Add your name first"); name.focus(); return; }
    if (busy) return; busy = true; store.setName(n);
    try {
      const r = await api("/api/rooms", { hostName: n });
      const session = { id: r.id, token: r.token };
      store.set(r.code, session);
      if (solo) {
        await api(`/api/rooms/${r.code}/act`, { token: r.token, type: "bots", total: 6 });
        await api(`/api/rooms/${r.code}/act`, { token: r.token, type: "start" });
      }
      history.pushState({}, "", `/r/${r.code}`);
      connect(r.code, session);
    } catch (e) { toast(e.message); busy = false; }
  };
  mount(
    bar(),
    h("div", { class: "page" },
      h("section", { class: "hero" },
        hat("hat"),
        h("h1", null, "Someone in Santa's workshop is sabotaging Christmas."),
        h("p", { class: "lead" }, "A live party game for your group chat. One of you is a Naughty Elf. Wrap gifts, spot the saboteur, vote them out."),
        h("p", { class: "small muted" }, "Free. No accounts. Nothing to install."),
      ),
      h("form", { class: "card", onsubmit: (e) => { e.preventDefault(); create(false); } },
        h("div", { class: "field" }, h("label", { for: "hostName" }, "Your name"), name),
        h("button", { class: "btn block", type: "submit" }, "Start a game with friends"),
        h("button", { class: "btn gold block", type: "button", onclick: () => create(true) }, "Play solo against bots"),
        h("p", { class: "small muted" }, "Solo mode fills the workshop with five bot elves and starts straight away, so you can try it in 10 seconds."),
      ),
      h("section", { class: "card flat" },
        h("h2", null, "How a game goes"),
        h("ol", { class: "steps" },
          h("li", null, h("p", null, h("b", null, "Secret roles. "), "Everyone secretly becomes a Helper, except one Naughty Elf. Only you can see your own role.")),
          h("li", null, h("p", null, h("b", null, "Work the shift. "), "Helpers wrap and sort gifts to fill the pile. The Naughty Elf secretly jams stations to spoil it.")),
          h("li", null, h("p", null, h("b", null, "Argue, then vote. "), "A jam shows which station broke and who was working there. Talk it out on your call or chat, then vote someone off the floor.")),
        ),
      ),
      h("section", { class: "card flat" },
        h("h2", null, "Questions"),
        faq("How many people can play?", "Four to ten. You can add bots to fill the workshop."),
        faq("Can the host rig who the Naughty Elf is?", "No. The roles are locked with a fingerprint when the game starts. At the end your own browser re-checks it against the revealed roles."),
        faq("Can I see other people's roles in my page?", "No. The server sends each phone only its own role."),
        faq("How long does a game take?", "About 7 minutes in quick mode, 10 in normal."),
      ),
    ),
  );
}
const faq = (q, a) => h("details", { class: "fold" }, h("summary", null, q), h("div", null, h("p", { class: "muted" }, a)));

// ---------- join ----------
async function showJoin(code) {
  let info;
  try { info = await api(`/api/rooms/${code}/peek`); } catch (e) {
    return mount(bar(), h("div", { class: "page" }, h("div", { class: "card" }, h("h2", null, "Game not found"), h("p", { class: "muted" }, e.message), h("button", { class: "btn", onclick: () => go("/") }, "Start a new game"))));
  }
  const name = h("input", { id: "name", placeholder: "Your name", maxlength: 20, autocomplete: "given-name", value: store.name() });
  const btn = h("button", { class: "btn block", type: "submit" }, "Join the workshop");
  mount(bar(), h("div", { class: "page" },
    h("section", { class: "hero" }, hat("hat"), h("p", { class: "muted" }, `${info.host} invited you to`), h("h1", null, info.name),
      h("p", { class: "lead" }, `${info.count} elf${info.count === 1 ? "" : "s"} in so far. One of you is secretly the Naughty Elf.`)),
    info.phase !== "lobby"
      ? h("div", { class: "card" }, h("h2", null, "This game already started"), h("p", { class: "muted" }, "Ask the host to start another one, or start your own."), h("button", { class: "btn", onclick: () => go("/") }, "Start my own game"))
      : h("form", { class: "card", onsubmit: async (e) => {
          e.preventDefault();
          const n = name.value.trim();
          if (!n) { toast("Add your name first"); return; }
          btn.disabled = true; store.setName(n);
          try {
            const r = await api(`/api/rooms/${code}/join`, { name: n });
            const session = { id: r.id, token: r.token };
            store.set(code, session);
            connect(code, session);
          } catch (err) { toast(err.message); btn.disabled = false; }
        } },
        h("div", { class: "field" }, h("label", { for: "name" }, "Your name"), name), btn,
        h("p", { class: "small muted" }, "Just a name. No account.")),
  ));
}

// ---------- phase views ----------
function render() {
  const st = S.st;
  const key = { lobby: "lobby", roles: "roles", work: "work", meeting: "meeting", vote: "meeting", result: "result", over: "over" }[st.phase];
  if (!S.view || S.view.key !== key) {
    S.view?.stop?.();
    S.view = ({ lobby: lobbyView, roles: rolesView, work: workView, meeting: meetingView, result: resultView, over: overView })[key]();
    S.view.key = key;
    mount(...S.view.nodes);
    if (key === "meeting") vibrate([120, 60, 120]);
  }
  S.view.update(st);
}

const rolePill = (role) => h("span", { class: `badge-role ${role}` }, role === "naughty" ? "Naughty Elf" : "Helper");
const personRow = (p, extra) => h("div", { class: `person ${p.id === S.session.id ? "me" : ""} ${p.alive === false ? "outp" : ""}` }, avatar(p), h("span", { class: "nm" }, p.name, p.id === S.session.id ? " (you)" : ""), p.isHost && h("span", { class: "tag host" }, "Host"), p.bot && h("span", { class: "tag" }, "Bot"), extra);

function lobbyView() {
  const people = h("div", { class: "people" });
  const hostBox = h("div", { class: "card" });
  const wait = h("p", { class: "muted" });
  const codeEl = h("span", { class: "code-chip" }, S.code);
  const url = `${location.origin}/r/${S.code}`;
  const wa = `https://wa.me/?text=${encodeURIComponent(`Join my Naughty Elf game. One of us is sabotaging Christmas and one of us is lying. ${url}`)}`;
  const nodes = [
    bar(codeEl),
    h("div", { class: "page" },
      h("section", { class: "card" },
        h("h2", null, "Invite your elves"),
        h("p", { class: "muted small" }, "Anyone with this link can join until the host starts."),
        h("span", { class: "mono", tabindex: 0, style: "color:var(--cream);font-size:.95rem" }, url),
        h("div", { class: "row" },
          h("a", { class: "btn wa small", target: "_blank", rel: "noopener", href: wa }, "Send on WhatsApp"),
          h("button", { class: "btn line small", onclick: () => copy(url, "Link copied") }, "Copy link"),
          h("a", { class: "btn line small", target: "_blank", rel: "noopener", href: `/tv/${S.code}` }, "Open big screen")),
        h("p", { class: "small muted" }, "Big screen: open it on a TV or laptop so everyone can watch the workshop together. It never shows secret roles.")),
      h("section", { class: "card" }, h("h2", { id: "ptitle" }, "In the workshop"), people),
      hostBox,
      wait,
      h("details", { class: "fold" }, h("summary", null, "How it works"),
        h("div", null,
          h("p", { class: "muted" }, "Everyone gets a secret role. Helpers wrap and sort gifts. The Naughty Elf secretly jams a station, which spoils gifts."),
          h("p", { class: "muted" }, "A jam tells everyone which station broke and who was working there. Argue, then vote someone off the floor."),
          h("p", { class: "muted" }, "Helpers win by finishing the gift pile or voting out every Naughty Elf. The Naughty Elf wins by outnumbering the helpers or running out the clock."))),
    ),
  ];
  return {
    nodes,
    update(st) {
      const n = st.players.length;
      people.replaceChildren(...st.players.map((p) => personRow(p, st.me.isHost && !p.isHost && !p.bot && h("button", { class: "btn line small", onclick: () => act("kick", { id: p.id }) }, "Remove"))));
      document.getElementById("ptitle").textContent = `In the workshop (${n}/10)`;
      hostBox.hidden = !st.me.isHost;
      wait.hidden = st.me.isHost;
      wait.textContent = `Waiting for ${st.players.find((p) => p.isHost)?.name || "the host"} to start the shift.`;
      if (st.me.isHost) {
        hostBox.replaceChildren(
          h("h2", null, "Host controls"),
          h("div", { class: "row" },
            ...[["quick", "Quick (about 7 min)"], ["normal", "Normal (about 10 min)"]].map(([v, l]) => h("button", { class: "chip", "aria-pressed": String(st.speed === v), onclick: () => act("speed", { value: v }) }, l))),
          h("div", { class: "row" },
            n < 6 && h("button", { class: "btn line small", onclick: () => act("bots", { total: 6 }) }, "Fill to 6 with bots"),
            st.players.some((p) => p.bot) && h("button", { class: "btn line small", onclick: () => act("removebots") }, "Remove bots")),
          h("button", { class: "btn block", disabled: n < 4, onclick: () => act("start") }, n < 4 ? `Need ${4 - n} more elf${4 - n === 1 ? "" : "s"}` : "Start the shift"),
          n < 4 && h("p", { class: "small muted" }, "Add bots to fill the workshop, or wait for friends."),
        );
      }
    },
  };
}

function rolesView() {
  let shown = false;
  const card = h("div", { class: "rolecard", role: "button", tabindex: 0, "aria-label": "Press and hold to reveal your secret role" });
  const front = h("div", { class: "face front" });
  const back = h("div", { class: "face back" }, h("span", null, "Hold to reveal"));
  card.append(back, front);
  const timer = h("p", { class: "muted" });
  const set = (v) => { shown = v; card.classList.toggle("show", v); };
  card.addEventListener("pointerdown", (e) => { e.preventDefault(); set(true); });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) card.addEventListener(ev, () => set(false));
  card.addEventListener("keydown", (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); set(!shown); } });
  card.addEventListener("contextmenu", (e) => e.preventDefault());
  let timerId;
  const nodes = [h("div", { class: "roles" }, h("div", { class: "page", style: "justify-items:center;text-align:center" },
    h("h2", null, "Your secret role"), h("p", { class: "muted small" }, "Shield your screen. Press and hold the card to look."), card, timer))];
  return {
    nodes,
    stop() { clearInterval(timerId); },
    update(st) {
      const naughty = st.me.role === "naughty";
      front.className = `face front ${st.me.role}`;
      front.replaceChildren(
        rolePill(st.me.role),
        h("h2", null, naughty ? "You are the Naughty Elf" : "You are a Helper"),
        h("p", null, naughty ? "Jam stations to spoil gifts. Stay out of trouble and don't get voted out." : "Wrap and sort gifts. Work out who is jamming the stations."),
        naughty && st.me.mates.length > 0 && h("p", { class: "small" }, `Your partner in crime: ${st.me.mates.map((m) => m.name).join(", ")}`),
      );
      clearInterval(timerId);
      const tick = () => { timer.textContent = `Shift starts in ${fmt(st.phaseEndsAt - clock())}`; };
      tick(); timerId = setInterval(tick, 250);
    },
  };
}

function workView() {
  let lastTask = null, taskCtl = null, raf, hudTimer;
  const timeBar = h("i"), timeMeter = h("div", { class: "meter time", "aria-hidden": "true" }, timeBar);
  const timeTxt = h("span", { class: "big" }), roundTxt = h("span", { class: "small muted" });
  const giftBar = h("i"), giftTxt = h("span", { class: "small muted" });
  const roleBtn = h("button", { class: "rolebadge" }, "Show my role");
  let roleShown = false;
  roleBtn.addEventListener("click", () => { roleShown = !roleShown; paintRole(); });
  const paintRole = () => {
    const role = S.st?.me.role;
    roleBtn.className = `rolebadge ${roleShown ? "shown " + role : ""}`;
    roleBtn.textContent = roleShown ? (role === "naughty" ? "You are the Naughty Elf" : "You are a Helper") : "Tap to check my role";
  };
  const stationBox = h("div", { class: "stations" });
  const taskBox = h("section", { class: "card" });
  const naughtyBox = h("section", { class: "card" });
  const meetBtn = h("button", { class: "btn line block", onclick: () => act("meeting") }, "Call emergency meeting");
  const log = h("div", { class: "log" });
  const nodes = [
    bar(h("span", { class: "code-chip" }, S.code)),
    h("div", { class: "page" },
      h("div", { class: "hud card" },
        h("div", { class: "stat" }, timeTxt, roundTxt),
        timeMeter,
        h("div", { class: "stat", style: "margin-top:12px" }, h("b", null, "Gift pile"), giftTxt),
        h("div", { class: "meter", "aria-label": "Gift pile progress" }, giftBar),
        h("div", { class: "row", style: "justify-content:space-between;margin-top:6px" }, roleBtn)),
      taskBox, naughtyBox,
      h("section", { class: "card" }, h("h2", null, "Stations"), stationBox, h("p", { class: "small muted" }, "When a station jams, the elves working there are your clues.")),
      meetBtn,
      h("section", { class: "card flat" }, h("h3", null, "Workshop news"), log),
    ),
  ];
  const loop = () => {
    const st = S.st;
    if (st) {
      const left = st.phaseEndsAt - clock();
      timeTxt.textContent = fmt(left);
      const span = st.speed === "normal" ? 60000 : 40000;
      const f = Math.max(0, Math.min(1, left / span));
      timeBar.style.width = `${f * 100}%`;
      timeMeter.classList.toggle("low", left < 10000);
      for (const el of stationBox.querySelectorAll("[data-jam]")) {
        const l = Number(el.dataset.jam) - clock();
        el.textContent = l > 0 ? `Jammed ${Math.ceil(l / 1000)}s` : "";
        el.hidden = l <= 0;
        el.parentElement.parentElement.classList.toggle("jammed", l > 0);
      }
      const nb = naughtyBox.querySelector("[data-jam-btn]");
      if (nb) {
        const l = st.me.jamReadyAt - clock();
        nb.disabled = l > 0;
        nb.textContent = l > 0 ? `Jam ready in ${Math.ceil(l / 1000)}s` : "Jam my station";
      }
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  return {
    nodes,
    stop() { cancelAnimationFrame(raf); taskCtl?.stop?.(); },
    update(st) {
      paintRole();
      roundTxt.textContent = `Round ${st.round} of ${st.maxRounds}`;
      giftBar.style.width = `${Math.min(100, (st.progress / Math.max(1, st.target)) * 100)}%`;
      giftTxt.textContent = `${st.progress} of ${st.target} gifts`;
      meetBtn.hidden = !st.me.alive;
      meetBtn.disabled = st.me.meetings < 1;
      meetBtn.textContent = st.me.meetings < 1 ? "Emergency meeting used" : "Call emergency meeting (1 left)";
      log.replaceChildren(...st.log.slice().reverse().slice(0, 5).map((l) => h("p", null, l.text)));
      // stations
      stationBox.replaceChildren(...st.stations.map((s) => {
        const members = st.players.filter((p) => p.station === s.id && p.alive);
        return h("div", { class: `station ${st.me.station === s.id ? "mine" : ""}` },
          h("div", { class: "top" }, h("span", null, s.name, st.me.station === s.id ? " (you)" : ""), h("span", { class: "jamtag", "data-jam": s.jammedUntil, hidden: s.jammedUntil <= clock() })),
          h("div", { class: "faces" }, members.map((p) => h("span", { class: "row", style: "gap:6px" }, avatar(p, "sm"), h("span", { class: "small" }, p.id === st.me.id ? "You" : p.name)))));
      }));
      // task
      if (!st.me.alive) {
        taskCtl?.stop?.(); lastTask = null; taskCtl = null;
        taskBox.replaceChildren(h("h2", null, "You're out"), h("p", { class: "muted" }, "Watch the workshop. You can't vote or chat, but you can see who gets jammed."));
      } else if (!st.me.task) {
        taskBox.replaceChildren(h("p", { class: "muted" }, "Getting your next task…"));
      } else if (st.me.task.id !== lastTask) {
        lastTask = st.me.task.id;
        taskCtl?.stop?.();
        const stName = st.stations.find((s) => s.id === st.me.station)?.name || "your station";
        taskCtl = st.me.task.kind === "sort" ? sortTask(st.me.task, stName) : wrapTask(st.me.task, stName);
        taskBox.replaceChildren(taskCtl.root);
      }
      // jam button for the Naughty Elf
      if (st.me.role === "naughty" && st.me.alive) {
        if (!naughtyBox.firstChild) naughtyBox.append(
          h("h2", null, "Naughty Elf powers"),
          h("p", { class: "small muted" }, "You can only jam the station you're working at, so the elves next to you will be suspects. Your gifts don't count, but they look real."),
          h("button", { class: "btn block", "data-jam-btn": "1", onclick: () => act("jam").then(() => vibrate(80)).catch(() => {}) }, "Jam my station"));
        naughtyBox.hidden = false;
      } else naughtyBox.hidden = true;
    },
  };
}

function wrapTask(task, stName) {
  let raf, ready = false, done = false;
  const needle = h("div", { class: "needle" });
  const zone = h("div", { class: "zone", style: `left:${(task.zone - task.width / 2) * 100}%;width:${task.width * 100}%` });
  const bar = h("div", { class: "wrapbar" }, zone, needle);
  const btn = h("button", { class: "btn block", disabled: true }, "Get ready…");
  const msg = h("p", { class: "small muted", "aria-live": "polite" }, "Tap when the needle is inside the green zone.");
  const root = h("div", { class: "task" }, h("h2", null, `Wrap a gift at the ${stName}`), bar, btn, msg);
  const t0 = performance.now();
  const pos = () => (Math.sin(((performance.now() - t0) / 1000) * task.speed * 2.4) + 1) / 2;
  const loop = () => {
    const p = pos();
    needle.style.left = `${p * 100}%`;
    if (!ready && performance.now() - t0 > 1400) { ready = true; btn.disabled = false; btn.textContent = "Wrap it"; }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  btn.addEventListener("click", async () => {
    if (!ready || done) return;
    const p = pos();
    const hit = Math.abs(p - task.zone) <= task.width / 2;
    if (!hit) { bar.classList.remove("flash-bad"); void bar.offsetWidth; bar.classList.add("flash-bad"); msg.textContent = "Missed. Try again."; return; }
    done = true; btn.disabled = true; bar.classList.add("flash-ok"); msg.textContent = "Wrapped.";
    try { await act("done", { task: task.id, ok: true }); } catch { done = false; btn.disabled = false; }
  });
  return { root, stop() { cancelAnimationFrame(raf); } };
}

function sortTask(task, stName) {
  const picks = new Array(task.items.length).fill(null);
  let ready = false, busy = false;
  const send = h("button", { class: "btn block", disabled: true }, "Send to the sleigh");
  const msg = h("p", { class: "small muted", "aria-live": "polite" }, "Put each gift in the right box.");
  const rows = task.items.map((item, i) => {
    const chips = task.bins.map((b, bi) => h("button", { class: "chip", "aria-pressed": "false", onclick: () => { picks[i] = bi; refresh(); } }, b));
    return { chips, el: h("div", { class: "sortitem" }, h("b", null, item), h("div", { class: "bins" }, chips)) };
  });
  const refresh = () => {
    rows.forEach((r, i) => r.chips.forEach((c, bi) => c.setAttribute("aria-pressed", String(picks[i] === bi))));
    send.disabled = !(ready && picks.every((v) => v != null)) || busy;
  };
  const timer = setTimeout(() => { ready = true; refresh(); }, 2400);
  send.addEventListener("click", async () => {
    busy = true; refresh();
    try { await act("done", { task: task.id, picks }); }
    catch { picks.fill(null); msg.textContent = "Some gifts went in the wrong box. Try again."; root.classList.remove("flash-bad"); void root.offsetWidth; root.classList.add("flash-bad"); }
    busy = false; refresh();
  });
  const root = h("div", { class: "task" }, h("h2", null, `Sort gifts at the ${stName}`), h("div", { class: "sortrow" }, rows.map((r) => r.el)), send, msg);
  return { root, stop() { clearTimeout(timer); } };
}

function evidenceBox(st) {
  if (!st.jams.length) return h("p", { class: "muted small" }, "No jams so far. Either the Naughty Elf is waiting, or the shift was clean.");
  return h("div", { class: "evidence" }, st.jams.map((j) => h("div", { class: "ev" }, h("b", null, `Round ${j.round}: ${j.stationName} jammed`), h("div", { class: "small muted" }, `Working there: ${j.members.map((m) => m.name).join(", ")}`))));
}

function meetingView() {
  let tid;
  const title = h("h1", { style: "font-size:1.6rem" }), sub = h("p", { class: "muted" });
  const timer = h("span", { class: "big" });
  const evidence = h("div"), chat = h("div", { class: "chat" }), votes = h("div", { class: "votes" });
  const input = h("input", { id: "say", placeholder: "Say something…", maxlength: 140, autocomplete: "off" });
  const form = h("form", { class: "row", style: "flex-wrap:nowrap", onsubmit: async (e) => { e.preventDefault(); const t = input.value.trim(); if (!t) return; input.value = ""; try { await act("chat", { text: t }); } catch { input.value = t; } } }, input, h("button", { class: "btn small", type: "submit" }, "Send"));
  const voteCard = h("section", { class: "card" }), chatCard = h("section", { class: "card" });
  chatCard.append(h("h2", null, "Discuss"), chat, form);
  const nodes = [bar(h("span", { class: "code-chip" }, S.code)), h("div", { class: "page" },
    h("section", { class: "card" }, h("div", { class: "stat" }, h("h2", null, "Emergency meeting"), timer), title, sub),
    h("section", { class: "card" }, h("h2", null, "Evidence"), evidence),
    voteCard, chatCard)];
  return {
    nodes,
    stop() { clearInterval(tid); },
    update(st) {
      const voting = st.phase === "vote";
      title.textContent = voting ? "Who should leave the workshop?" : st.meeting?.caller ? `${st.meeting.caller} called a meeting` : "The shift is over";
      sub.textContent = voting ? "Pick one elf, or skip if you're not sure." : "Compare notes. Voting opens when the timer ends.";
      clearInterval(tid);
      const tick = () => { timer.textContent = fmt(st.phaseEndsAt - clock()); };
      tick(); tid = setInterval(tick, 250);
      evidence.replaceChildren(evidenceBox(st));
      const atBottom = chat.scrollTop + chat.clientHeight >= chat.scrollHeight - 30;
      chat.replaceChildren(...(st.chat.length ? st.chat.map((m) => h("div", { class: "msg" }, avatar(find(m.id) || { name: m.name, tone: 0 }, "sm"), h("p", null, h("b", null, m.name), m.text))) : [h("p", { class: "muted small" }, "Nobody has spoken yet.")]));
      if (atBottom) chat.scrollTop = chat.scrollHeight;
      input.disabled = !st.me.alive;
      voteCard.hidden = !voting;
      if (voting) {
        const alivePeople = st.players.filter((p) => p.alive && p.id !== st.me.id);
        voteCard.replaceChildren(h("h2", null, "Vote"),
          st.me.alive ? h("div", { class: "votes" },
            alivePeople.map((p) => h("button", { class: "votebtn", "aria-pressed": String(st.me.vote === p.id), onclick: () => act("vote", { target: p.id }) }, avatar(p), h("span", { class: "nm" }, p.name), st.votes.includes(p.id) && h("span", { class: "check", title: "Has voted" }, "voted"))),
            h("button", { class: "votebtn", "aria-pressed": String(st.me.vote === "skip"), onclick: () => act("vote", { target: "skip" }) }, h("span", { class: "nm" }, "Skip, I'm not sure")))
          : h("p", { class: "muted" }, "You're out, so you can't vote."),
          h("p", { class: "small muted" }, `${st.votes.length} of ${st.players.filter((p) => p.alive).length} have voted.`));
      }
    },
  };
}

function resultView() {
  let tid;
  const body = h("div", { class: "verdict" });
  const timer = h("p", { class: "muted small" });
  const nodes = [bar(h("span", { class: "code-chip" }, S.code)), h("div", { class: "page" }, body, timer)];
  return {
    nodes,
    stop() { clearInterval(tid); },
    update(st) {
      const r = st.result;
      const max = Math.max(1, ...(r?.counts || []).map((c) => c.n), r?.skips || 0);
      body.replaceChildren(
        r?.ejected ? rolePill(r.ejected.role) : null,
        h("h1", { style: "font-size:2rem" }, r?.ejected ? `${r.ejected.name} was voted out` : "Nobody was voted out"),
        h("p", { class: "lead muted" }, r?.ejected ? (r.ejected.role === "naughty" ? "They were a Naughty Elf." : "They were only a Helper. The saboteur is still out there.") : "A tie or too many skips. The Naughty Elf is still out there."),
        h("div", { class: "card", style: "width:100%;text-align:left" }, h("h3", null, "Votes"),
          ...(r?.counts || []).map((c) => h("div", { class: "countbar" }, h("span", null, c.name), h("div", null, h("i", { style: `width:${(c.n / max) * 100}%` })), h("span", null, c.n))),
          h("div", { class: "countbar" }, h("span", null, "Skip"), h("div", null, h("i", { style: `width:${((r?.skips || 0) / max) * 100}%;background:var(--muted)` })), h("span", null, r?.skips || 0))),
      );
      clearInterval(tid);
      const tick = () => { timer.textContent = `Next: ${fmt(st.phaseEndsAt - clock())}`; };
      tick(); tid = setInterval(tick, 250);
    },
  };
}

function overView() {
  const head = h("div", { class: "verdict" });
  const proof = h("div", { class: "card" });
  const roles = h("div", { class: "rolelist" });
  const again = h("div", { class: "card" });
  const nodes = [bar(h("span", { class: "code-chip" }, S.code)), h("div", { class: "page" }, head, h("section", { class: "card" }, h("h2", null, "Who was who"), roles), evidenceHolder(), proof, again)];
  function evidenceHolder() { return h("section", { class: "card", id: "evid" }); }
  let verified = false;
  return {
    nodes,
    update(st) {
      const hw = st.winner === "helpers";
      head.className = `verdict win-${st.winner}`;
      head.replaceChildren(
        rolePill(hw ? "helper" : "naughty"),
        h("h1", null, hw ? "Christmas is saved" : "Christmas is spoiled"),
        h("p", { class: "lead muted" }, st.reason),
        h("p", null, `${st.progress} of ${st.target} gifts wrapped`),
        st.me.role && h("p", { class: "small muted" }, `You were ${st.me.role === "naughty" ? "a Naughty Elf" : "a Helper"}.`),
      );
      const rv = st.reveal;
      roles.replaceChildren(...st.players.map((p) => personRow(p, rolePill(rv.roles.find((r) => r.id === p.id)?.role || "helper"))));
      document.getElementById("evid").replaceChildren(h("h2", null, "The jam trail"), evidenceBox(st));
      if (!verified) {
        verified = true;
        proof.replaceChildren(h("h2", null, "Was it fair?"), h("p", { class: "muted small" }, "Checking in this browser…"));
        (async () => {
          try {
            const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${rv.salt}:${rv.roleLine}`));
            const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
            const lineOk = rv.roleLine === st.players.map((p) => `${p.id}:${rv.roles.find((r) => r.id === p.id)?.role === "naughty" ? "n" : "h"}`).join(",");
            const ok = hex === st.commit && lineOk;
            proof.replaceChildren(h("h2", null, "Was it fair?"),
              h("div", { class: ok ? "ok-box" : "bad-box" }, ok ? "Verified. The roles were locked before the first shift. Nobody, including the host, could change who the Naughty Elf was." : "The check failed. Don't trust this result."),
              h("p", { class: "mono" }, `Locked at the start: ${st.commit}`));
          } catch { proof.replaceChildren(h("h2", null, "Was it fair?"), h("p", { class: "muted small" }, "This browser can't run the check. It needs a secure connection.")); }
        })();
      }
      const share = `Naughty Elf: ${hw ? "the helpers saved Christmas" : "the Naughty Elf spoiled Christmas"}. Think you can spot the saboteur? ${location.origin}`;
      again.replaceChildren(
        st.me.isHost ? h("button", { class: "btn block", onclick: () => act("again") }, "Play again with the same elves") : h("p", { class: "muted" }, "The host can start another round."),
        h("a", { class: "btn wa block", target: "_blank", rel: "noopener", href: `https://wa.me/?text=${encodeURIComponent(share)}` }, "Share on WhatsApp"),
        h("button", { class: "btn line block", onclick: () => go("/") }, "Leave"));
    },
  };
}

// ---------- big screen (TV / laptop) ----------
function showTv(code) {
  document.body.classList.add("tv");
  let st = null, skew = 0, alarm = null, prevJams = 0, timers = [];
  const root = h("div", { class: "tvroot" });
  mount(root);
  const es = new EventSource(`/api/rooms/${code}/events?screen=1`);
  S.es = es;
  const left = () => (st ? st.phaseEndsAt - (Date.now() + skew) : 0);
  const tick = setInterval(() => {
    for (const el of timers) el.textContent = fmt(left());
    if (alarm && Date.now() > alarm.until) { alarm = null; draw(); }
  }, 250);
  S.view = { stop() { clearInterval(tick); } };
  es.addEventListener("state", (e) => {
    st = JSON.parse(e.data); skew = st.now - Date.now();
    if (st.phase === "work" && st.jams.length > prevJams) { const j = st.jams[st.jams.length - 1]; alarm = { text: `${j.stationName} jammed!`, until: Date.now() + 3500 }; }
    prevJams = st.jams.length;
    draw();
  });
  es.onerror = async () => { try { await api(`/api/rooms/${code}/peek`); } catch (err) { es.close(); root.replaceChildren(h("div", { class: "tvcenter" }, h("h1", null, "This game has ended"))); } };
  const timerEl = () => { const el = h("span", { class: "tvtimer" }, fmt(left())); timers.push(el); return el; };
  const face = (p, big) => h("div", { class: `tvface ${p.alive ? "" : "out"}` }, avatar(p, big ? "" : "sm"), h("span", null, p.name), st.votes?.includes(p.id) && h("i", { class: "check" }, "voted"));
  function pile() {
    const n = 20, on = Math.round((st.progress / Math.max(1, st.target)) * n);
    return h("div", { class: "tvpile" },
      h("div", { class: "tvgifts" }, Array.from({ length: n }, (_, i) => h("div", { class: `gift ${i < on ? "on" : ""} g${i % 4}` }))),
      h("div", { class: "tvnum" }, `${st.progress} / ${st.target} gifts`));
  }
  function draw() {
    if (!st) return;
    timers = [];
    const join = `${location.host}/r/${code}`;
    const head = h("div", { class: "tvhead" }, h("span", { class: "wordmark" }, hat("sm-hat"), "Naughty Elf"), h("span", { class: "tvjoin" }, "Join at ", h("b", null, join)), h("span", { class: "code-chip" }, code));
    let body;
    if (st.phase === "lobby") {
      body = h("div", { class: "tvcenter" }, h("h1", null, "Join the workshop"), h("p", { class: "tvbig" }, join),
        h("div", { class: "tvroster" }, st.players.map((p) => face(p, true))),
        h("p", { class: "muted" }, `${st.players.length} of 10 elves in. The host starts the game from their phone.`));
    } else if (st.phase === "roles") {
      body = h("div", { class: "tvcenter" }, h("h1", null, "Check your phone"), h("p", { class: "tvbig" }, "Press and hold your card to see your secret role."), timerEl());
    } else if (st.phase === "work") {
      body = h("div", { class: "tvgrid" },
        h("section", null, h("div", { class: "tvrow" }, h("h2", null, `Round ${st.round} of ${st.maxRounds}`), timerEl()), pile(),
          h("p", { class: "tvnews" }, st.log[st.log.length - 1]?.text || "")),
        h("section", { class: "tvstations" }, st.stations.map((s) => {
          const members = st.players.filter((p) => p.station === s.id && p.alive);
          const jam = s.jammedUntil > Date.now() + skew;
          return h("div", { class: `station ${jam ? "jammed" : ""}` }, h("div", { class: "top" }, h("span", null, s.name), jam && h("span", { class: "jamtag" }, "JAMMED")), h("div", { class: "faces" }, members.map((p) => face(p))));
        })));
    } else if (st.phase === "meeting" || st.phase === "vote") {
      body = h("div", { class: "tvgrid" },
        h("section", null, h("div", { class: "tvrow" }, h("h2", null, st.phase === "vote" ? "Vote now" : st.meeting?.caller ? `${st.meeting.caller} called a meeting` : "Time to talk"), timerEl()),
          evidenceBox(st),
          st.phase === "vote" && h("div", { class: "tvroster" }, st.players.filter((p) => p.alive).map((p) => face(p, true)))),
        h("section", null, h("h2", null, "Discussion"), h("div", { class: "tvchat" }, st.chat.slice(-7).map((m) => h("div", { class: "msg" }, avatar(find2(m.id) || { name: m.name, tone: 0 }, "sm"), h("p", null, h("b", null, m.name), m.text))))));
    } else if (st.phase === "result") {
      const r = st.result;
      body = h("div", { class: "tvcenter" }, r?.ejected ? rolePill(r.ejected.role) : null,
        h("h1", null, r?.ejected ? `${r.ejected.name} was voted out` : "Nobody was voted out"),
        h("p", { class: "tvbig" }, r?.ejected ? (r.ejected.role === "naughty" ? "They were a Naughty Elf." : "They were only a Helper.") : "The Naughty Elf is still out there."));
    } else {
      const hw = st.winner === "helpers";
      body = h("div", { class: "tvcenter" }, rolePill(hw ? "helper" : "naughty"), h("h1", null, hw ? "Christmas is saved" : "Christmas is spoiled"), h("p", { class: "tvbig" }, st.reason),
        h("div", { class: "tvroster" }, st.players.map((p) => h("div", { class: "tvface" }, avatar(p), h("span", null, p.name), rolePill(st.reveal.roles.find((r) => r.id === p.id)?.role || "helper")))),
        h("p", { class: "mono" }, `Roles were locked before the game: ${st.commit}`));
    }
    root.replaceChildren(head, body, alarm && h("div", { class: "tvalarm" }, h("span", null, alarm.text)));
  }
  const find2 = (id) => st?.players.find((p) => p.id === id);
}

start();
