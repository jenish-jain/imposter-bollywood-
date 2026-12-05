import { getStore } from "@netlify/blobs";
import { randomInt, randomUUID } from "node:crypto";
import { SEED } from "../../data/seed.mjs";

export const config = { path: "/api" };

const ONLINE_MS = 20_000;
const rooms = () => getStore({ name: "rooms", consistency: "strong" });
const wordStore = () => getStore({ name: "words", consistency: "strong" });

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

/* ---------- words ---------- */
async function loadCustom() {
  return (await wordStore().get("custom", { type: "json" })) || {};
}
async function allWords() {
  const custom = await loadCustom();
  const out = {};
  for (const [c, list] of Object.entries(SEED)) out[c] = [...list];
  for (const [c, list] of Object.entries(custom)) {
    out[c] = out[c] || [];
    const seen = new Set(out[c].map((w) => w.toLowerCase()));
    for (const w of list) if (!seen.has(w.toLowerCase())) { out[c].push(w); seen.add(w.toLowerCase()); }
  }
  return { all: out, custom };
}
async function updateCustom(fn) {
  const s = wordStore();
  for (let i = 0; i < 8; i++) {
    const cur = await s.getWithMetadata("custom", { type: "json" });
    const data = cur?.data || {};
    const result = fn(data);
    const opts = i === 7 ? {} : cur ? (cur.etag ? { onlyIfMatch: cur.etag } : {}) : { onlyIfNew: true };
    const r = await s.setJSON("custom", data, opts);
    if (r?.modified !== false) return result;
    await sleep(30 + randomInt(120));
  }
  fail("Busy, please try again");
}

/* ---------- rooms ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const code = () => Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ"[randomInt(24)]).join("");

async function updateRoom(id, fn, { create = false } = {}) {
  const s = rooms();
  for (let i = 0; i < 6; i++) {
    const cur = await s.getWithMetadata(id, { type: "json" });
    if (!cur && !create) fail("Room not found");
    const room = cur?.data || newRoom(id);
    const res = await fn(room);
    if (res === NOWRITE) return room;
    room.updatedAt = Date.now();
    const last = i === 5;
    // Conditional write first; if it keeps getting rejected, fall back to a plain write
    // (a party game can tolerate a rare lost update better than a stuck room).
    const opts = last ? {} : cur ? (cur.etag ? { onlyIfMatch: cur.etag } : {}) : { onlyIfNew: true };
    const r = await s.setJSON(id, room, opts);
    if (r?.modified !== false) return room;
    console.warn("conditional write rejected", { id, attempt: i, etag: cur?.etag });
    await sleep(30 + randomInt(150));
  }
  fail("Room busy, try again");
}
const NOWRITE = Symbol("nowrite");

function newRoom(id) {
  return {
    id, hostId: null, players: [], phase: "lobby", round: null, roundNo: 0, recent: [],
    settings: { categories: ["Bollywood Movies"], imposters: 1, showCategory: true, mode: "classic" },
  };
}
const online = (p) => Date.now() - (p.lastSeen || 0) < ONLINE_MS;
const getP = (room, pid) => room.players.find((p) => p.id === pid);
const requireHost = (room, pid) => { if (room.hostId !== pid) fail("Only the host can do that"); };

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }

function startRound(room, words) {
  const participants = room.players.filter(online);
  if (participants.length < 3) fail("Need at least 3 players online");
  const cats = room.settings.categories.filter((c) => (words[c] || []).length >= 2);
  if (!cats.length) fail("Pick at least one category with 2+ words");
  // Category rotation: deal categories from a shuffled "bag" so every selected
  // category comes up once before any repeats, and never twice in a row.
  room.catBag = (room.catBag || []).filter((c) => cats.includes(c));
  if (!room.catBag.length) {
    room.catBag = shuffle([...cats]);
    if (cats.length > 1 && room.catBag[0] === room.lastCat) room.catBag.push(room.catBag.shift());
  }
  const category = room.catBag.shift();
  room.lastCat = category;

  // Word: random within the category, avoiding recently used words of that category.
  const list = words[category];
  let fresh = list.filter((w) => !room.recent.includes(`${category}|${w}`));
  if (!fresh.length) {
    room.recent = room.recent.filter((k) => !k.startsWith(`${category}|`));
    fresh = list;
  }
  const word = fresh[randomInt(fresh.length)];
  room.recent.push(`${category}|${word}`);
  const total = cats.reduce((n, c) => n + words[c].length, 0);
  while (room.recent.length > Math.min(300, Math.floor(total * 0.7))) room.recent.shift();
  let decoy = null;
  if (room.settings.mode === "decoy") {
    const others = words[category].filter((w) => w !== word);
    decoy = others[randomInt(others.length)];
  }
  const ids = participants.map((p) => p.id);
  const n = Math.max(1, Math.min(room.settings.imposters, ids.length - 2));
  const imposters = shuffle([...ids]).slice(0, n);
  room.roundNo += 1;
  room.round = { names: Object.fromEntries(participants.map((p) => [p.id, p.name])), no: room.roundNo, category, word, decoy, mode: room.settings.mode, participants: ids, imposters, starter: ids[randomInt(ids.length)], votes: {}, scored: false };
  room.phase = "reveal";
}

function finishRound(room) {
  const r = room.round;
  if (r.scored) return;
  const tally = {};
  Object.values(r.votes).forEach((t) => { tally[t] = (tally[t] || 0) + 1; });
  const max = Math.max(0, ...Object.values(tally));
  const top = Object.keys(tally).filter((k) => tally[k] === max);
  r.caught = max > 0 && top.length === 1 && r.imposters.includes(top[0]);
  r.tally = tally;
  for (const p of room.players) {
    if (!r.participants.includes(p.id)) continue;
    const isImp = r.imposters.includes(p.id);
    if (r.caught && !isImp) p.score += 1;
    if (!r.caught && isImp) p.score += 2;
  }
  r.scored = true;
  room.phase = "results";
}

function view(room, pid, words) {
  const r = room.round;
  const me = getP(room, pid);
  let card = null;
  if (r && (room.phase === "reveal" || room.phase === "voting") && r.participants.includes(pid)) {
    const isImp = r.imposters.includes(pid);
    if (r.mode === "decoy") card = { word: isImp ? r.decoy : r.word, category: r.category, decoy: true };
    else card = isImp ? { imposter: true, category: room.settings.showCategory ? r.category : null } : { word: r.word, category: r.category };
  }
  return {
    room: room.id, me: pid, joined: !!me, hostId: room.hostId, phase: room.phase, settings: room.settings,
    categories: Object.keys(words).map((c) => ({ name: c, count: words[c].length })),
    players: room.players.map((p) => ({ id: p.id, name: p.name, score: p.score, online: online(p), inRound: !!r?.participants.includes(p.id), voted: !!r && r.votes[p.id] != null })),
    round: r ? {
      no: r.no, starter: r.starter, names: r.names || {}, inRound: r.participants.includes(pid), myVote: r.votes[pid] || null, card,
      results: room.phase === "results" ? { word: r.word, decoy: r.decoy, category: r.category, imposters: r.imposters, tally: r.tally, caught: r.caught } : null,
    } : null,
  };
}

/* ---------- handler ---------- */
export default async (req) => {
  if (req.method === "GET") {
    // Health check: open /api in a browser to verify Blobs read/write works.
    const steps = {};
    try {
      const s = rooms();
      const key = "health-" + randomUUID();
      const w1 = await s.setJSON(key, { t: Date.now() }, { onlyIfNew: true });
      steps.write = w1 ?? "no result";
      const got = await s.getWithMetadata(key, { type: "json" });
      steps.read = got ? { data: got.data, etag: got.etag } : null;
      const w2 = got ? await s.setJSON(key, { t: 2 }, { onlyIfMatch: got.etag }) : null;
      steps.conditionalWrite = w2 ?? "no result";
      await s.delete(key);
      const { all } = await allWords();
      steps.categories = Object.keys(all).length;
      return json({ ok: true, steps });
    } catch (e) {
      return json({ ok: false, steps, error: String(e?.stack || e) }, 500);
    }
  }
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body;
  try { body = await req.json(); } catch { return json({ error: "Bad JSON" }, 400); }
  const { action } = body;
  const pid = String(body.pid || "");
  const roomId = String(body.room || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);

  try {
    if (action === "words") {
      const { all, custom } = await allWords();
      return json({ words: all, custom });
    }
    if (action === "addWords") {
      const category = String(body.category || "").trim().slice(0, 40);
      if (!category) fail("Category name needed");
      const list = String(body.text || "").split(/\n/).map((s) => s.trim().slice(0, 60)).filter(Boolean).slice(0, 300);
      if (!list.length) fail("Add at least one word (one per line)");
      const { all } = await allWords();
      const existing = new Set((all[category] || []).map((w) => w.toLowerCase()));
      const added = await updateCustom((data) => {
        data[category] = data[category] || [];
        let n = 0;
        for (const w of list) if (!existing.has(w.toLowerCase())) { data[category].push(w); existing.add(w.toLowerCase()); n++; }
        return n;
      });
      return json({ added });
    }
    if (action === "removeWord") {
      const category = String(body.category || ""), word = String(body.word || "");
      await updateCustom((data) => {
        if (data[category]) data[category] = data[category].filter((w) => w !== word);
        if (data[category] && !data[category].length) delete data[category];
      });
      return json({ ok: true });
    }

    if (action === "create") {
      const name = String(body.name || "").trim().slice(0, 20) || fail("Enter your name");
      const id = randomUUID();
      let rid;
      for (let i = 0; i < 5; i++) {
        rid = code();
        if (!(await rooms().get(rid))) break;
      }
      const { all } = await allWords();
      const room = await updateRoom(rid, (room) => {
        room.players.push({ id, name, score: 0, lastSeen: Date.now() });
        room.hostId = id;
      }, { create: true });
      return json({ pid: id, ...view(room, id, all) });
    }

    if (!roomId) fail("Room code needed");
    const { all } = await allWords();

    if (action === "join") {
      const name = String(body.name || "").trim().slice(0, 20) || fail("Enter your name");
      let newId = pid;
      const room = await updateRoom(roomId, (room) => {
        const existing = getP(room, pid);
        if (existing) { existing.name = name; existing.lastSeen = Date.now(); return; }
        if (room.players.length >= 20) fail("Room is full");
        if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase() && online(p))) fail("That name is taken in this room");
        const stale = room.players.find((p) => p.name.toLowerCase() === name.toLowerCase());
        if (stale) { newId = stale.id; stale.lastSeen = Date.now(); return; } // rejoin from a new device / cleared storage
        newId = randomUUID();
        room.players.push({ id: newId, name, score: 0, lastSeen: Date.now() });
        if (!room.hostId) room.hostId = newId;
      });
      return json({ pid: newId, ...view(room, newId, all) });
    }

    if (action === "state") {
      const room = await updateRoom(roomId, (room) => {
        const p = getP(room, pid);
        if (!p || Date.now() - (p.lastSeen || 0) < ONLINE_MS / 3) return NOWRITE;
        p.lastSeen = Date.now();
      });
      return json(view(room, pid, all));
    }

    const room = await updateRoom(roomId, (room) => {
      const me = getP(room, pid) || fail("You're not in this room");
      me.lastSeen = Date.now();
      switch (action) {
        case "settings": {
          requireHost(room, pid);
          const s = body.settings || {};
          if (Array.isArray(s.categories)) room.settings.categories = s.categories.filter((c) => all[c]).slice(0, 30);
          if (s.imposters != null) room.settings.imposters = Math.max(1, Math.min(5, parseInt(s.imposters) || 1));
          if (s.showCategory != null) room.settings.showCategory = !!s.showCategory;
          if (s.mode === "classic" || s.mode === "decoy") room.settings.mode = s.mode;
          break;
        }
        case "start": requireHost(room, pid); startRound(room, all); break;
        case "startVote": requireHost(room, pid); if (room.phase === "reveal") room.phase = "voting"; break;
        case "vote": {
          if (room.phase !== "voting") fail("Voting isn't open");
          const r = room.round;
          if (!r.participants.includes(pid)) fail("You're not in this round");
          if (!r.participants.includes(body.target) || body.target === pid) fail("Invalid vote");
          r.votes[pid] = body.target;
          const needed = r.participants.filter((id) => room.players.some((p) => p.id === id && online(p)));
          if (needed.every((id) => r.votes[id])) finishRound(room);
          break;
        }
        case "reveal": requireHost(room, pid); if (room.phase === "voting" || room.phase === "reveal") finishRound(room); break;
        case "lobby": requireHost(room, pid); room.phase = "lobby"; room.round = null; break;
        case "kick": {
          requireHost(room, pid);
          if (body.target === pid) fail("You can't kick yourself");
          room.players = room.players.filter((p) => p.id !== body.target);
          break;
        }
        case "claimHost": {
          const host = getP(room, room.hostId);
          if (host && online(host)) fail("Host is still online");
          room.hostId = pid;
          break;
        }
        case "resetScores": requireHost(room, pid); room.players.forEach((p) => (p.score = 0)); break;
        case "leave": {
          room.players = room.players.filter((p) => p.id !== pid);
          if (room.hostId === pid) room.hostId = (room.players.find(online) || room.players[0])?.id || null;
          const r = room.round;
          if (r && (room.phase === "reveal" || room.phase === "voting") && r.participants.includes(pid)) {
            delete r.votes[pid];
            Object.keys(r.votes).forEach((v) => { if (r.votes[v] === pid) delete r.votes[v]; });
            const remaining = r.participants.filter((id) => room.players.some((p) => p.id === id));
            const impsLeft = r.imposters.filter((id) => remaining.includes(id));
            if (!impsLeft.length || remaining.length < 3) {
              finishRound(room); // imposter(s) gone or too few players: reveal and move on
            } else if (room.phase === "voting") {
              const needed = remaining.filter((id) => room.players.some((p) => p.id === id && online(p)));
              if (needed.every((id) => r.votes[id])) finishRound(room);
            }
          }
          break;
        }
        default: fail("Unknown action");
      }
    });
    return json(view(room, pid, all));
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    console.error(e);
    return json({ error: "Server error: " + String(e?.message || e).slice(0, 200) }, 500);
  }
};
