// Pure logic shared by the web app (js/app.js) and the data script (scripts/update.mjs).
// No DOM, no network: everything here is unit-tested in tests/core.test.mjs.

export const TEAMS = {
  ARI: "Cardinals", ATL: "Falcons", BAL: "Ravens", BUF: "Bills", CAR: "Panthers", CHI: "Bears",
  CIN: "Bengals", CLE: "Browns", DAL: "Cowboys", DEN: "Broncos", DET: "Lions", GB: "Packers",
  HOU: "Texans", IND: "Colts", JAC: "Jaguars", KC: "Chiefs", LA: "Rams", LAC: "Chargers",
  LV: "Raiders", MIA: "Dolphins", MIN: "Vikings", NE: "Patriots", NO: "Saints", NYG: "Giants",
  NYJ: "Jets", PHI: "Eagles", PIT: "Steelers", SEA: "Seahawks", SF: "49ers", TB: "Buccaneers",
  TEN: "Titans", WAS: "Commanders",
};

// Other sources spell a few teams differently (ESPN: WSH, JAX, LAR; Kalshi: LAR).
const ALIASES = { WSH: "WAS", JAX: "JAC", LAR: "LA", LVR: "LV", OAK: "LV", SD: "LAC", STL: "LA" };
export const teamCode = (abbr) => {
  const a = String(abbr || "").toUpperCase();
  return ALIASES[a] || a;
};

// ESPN's live status ("11:46 - 3rd", "Halftime", "End of 2nd") -> "3rd qtr 11:46", "Halftime", ...
export function liveText(detail) {
  const m = /^(.*?)\s*-\s*(\d)(st|nd|rd|th)$/.exec(detail || "");
  if (m) return `${m[2]}${m[3]} qtr ${m[1]}`.trim();
  return detail || "";
}

// Apply a live ESPN scoreboard to the loaded weeks. Updates status, score and live text of
// matching games in place and returns how many changed. Never touches picks or odds.
export function applyLiveScoreboard(weeks, espn) {
  const wkNo = espn?.week?.number, w = weeks.find((x) => x.week === wkNo);
  if (!w || !Array.isArray(espn.events)) return 0;
  let changed = 0;
  espn.events.forEach((e) => {
    const c = e.competitions?.[0];
    const a = c?.competitors?.find((x) => x.homeAway === "away"), h = c?.competitors?.find((x) => x.homeAway === "home");
    if (!a || !h) return;
    const g = w.games.find((x) => x.away === teamCode(a.team.abbreviation) && x.home === teamCode(h.team.abbreviation));
    if (!g) return;
    const t = e.status?.type || {};
    const status = t.state === "in" ? "live" : t.state === "post" && t.completed ? "final" : null;
    if (!status) return;   // still scheduled (or postponed): leave the file's view alone
    const before = JSON.stringify([g.status, g.score, g.live]);
    g.status = status;
    g.score = [Number(a.score) || 0, Number(h.score) || 0];
    if (status === "live") g.live = liveText(t.shortDetail); else delete g.live;
    if (status === "live") { g.period = e.status?.period || null; if (e.id) g.espnId ||= e.id; } else delete g.period;
    if (JSON.stringify([g.status, g.score, g.live]) !== before) changed++;
  });
  return changed;
}

/* ---------- ESPN box score (live and final player stats) ---------- */
export const normName = (n) => String(n || "").toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "").replace(/[^a-z]/g, "");
export const STAT_OF = { "passing yards": "passYds", "rushing yards": "rushYds", "receiving yards": "recYds", "receptions": "rec", "passing touchdowns": "passTD", "touchdowns": "td" };
export const STAT_UNIT = { passYds: "pass yds", rushYds: "rush yds", recYds: "rec yds", rec: "catches", passTD: "pass TD", td: "TD" };
export function parseBox(summary) {
  const out = {};
  (summary?.boxscore?.players || []).forEach((t) => (t.statistics || []).forEach((cat) => {
    const col = (lbl) => (cat.labels || []).indexOf(lbl);
    (cat.athletes || []).forEach((a) => {
      const n = normName(a.athlete?.displayName); if (!n || !a.stats) return;
      const v = (lbl) => { const i = col(lbl); return i < 0 ? 0 : parseFloat(a.stats[i]) || 0; };
      const st = (out[n] ||= { passYds: 0, rushYds: 0, recYds: 0, rec: 0, passTD: 0, td: 0 });
      if (cat.name === "passing") { st.passYds = v("YDS"); st.passTD = v("TD"); }
      if (cat.name === "rushing") { st.rushYds = v("YDS"); st.td += v("TD"); }
      if (cat.name === "receiving") { st.recYds = v("YDS"); st.rec = v("REC"); st.td += v("TD"); }
    });
  }));
  return out;
}
// For a prop bet like "40+ receiving yards": its stat key, line and unit, or null.
export function propLine(bet) {
  const m = /^(\d+(?:\.\d+)?)\+\s+(.+)$/.exec(bet || "");
  const key = m && STAT_OF[m[2].toLowerCase()];
  return key ? { key, line: Number(m[1]), unit: STAT_UNIT[key] } : null;
}
// A player's number for that stat from a parsed box score (0 if he has none).
export const statFor = (box, player, key) => box?.[normName(player)]?.[key] ?? 0;

// Tiers by the pick's win probability (percent).
export const TIERS = [["lock", "Lock", 72], ["lean", "Lean", 60], ["flip", "Coin flip", 0]];
export const tierOf = (p) => TIERS.find((t) => p >= t[2]);

// Verdict band: an offered price is "good"/"poor" when the estimate beats/trails break-even by more than this.
export const EDGE_BAND = 0.02;

/* ---------- odds math ---------- */

// American moneyline -> implied probability including the book's margin.
export function impliedFromAmerican(ml) {
  const n = typeof ml === "string" ? parseFloat(ml.replace(/[^\d.+-]/g, "")) : ml;
  if (!Number.isFinite(n) || n === 0 || Math.abs(n) < 100) return null;
  return n < 0 ? -n / (-n + 100) : 100 / (n + 100);
}

// Remove the margin from a two-way market by normalising the implied probabilities to sum to 1.
export function noVig(impliedA, impliedB) {
  if (!(impliedA > 0) || !(impliedB > 0)) return null;
  const s = impliedA + impliedB;
  return [impliedA / s, impliedB / s];
}

// Average no-vig away-team probability across several books' [awayML, homeML] pairs.
export function consensusAwayProb(pairs) {
  const ps = pairs
    .map(([a, h]) => noVig(impliedFromAmerican(a), impliedFromAmerican(h)))
    .filter(Boolean)
    .map((x) => x[0]);
  if (!ps.length) return null;
  return ps.reduce((a, b) => a + b, 0) / ps.length;
}

/* ---------- games, legs, parlays ---------- */

export const winner = (g) =>
  g.status !== "final" || !g.score || g.score[0] === g.score[1] ? null : g.score[0] > g.score[1] ? g.away : g.home;

// Probability (0-1) that `team` wins game g. g.prob is the pick's probability in percent.
export const probFor = (g, team) => (g.prob == null ? 0.5 : (team === g.pick ? g.prob : 100 - g.prob) / 100);

// A leg is either [gameId, team] (picks, slips, suggested parlays) or an object
// {kind:"team"|"prop", game, team, player?, bet?, odds?, result?: "hit"|"miss"|null}.
export const legGame = (l) => (Array.isArray(l) ? l[0] : l.game);
export const legTeam = (l) => (Array.isArray(l) ? l[1] : l.team);
export const isProp = (l) => !Array.isArray(l) && l.kind === "prop";

// Kickoff has passed or the game is underway/finished.
export const locked = (g, now = Date.now()) => g.status !== "upcoming" || (!!g.start && now >= Date.parse(g.start));

export function legState(findGame) {
  return (leg) => {
    const game = findGame(legGame(leg));
    if (isProp(leg)) return leg.result || (game && locked(game) ? "live" : "pending");
    if (!game) return "pending";
    if (game.status === "final") return winner(game) === legTeam(leg) ? "hit" : "miss";
    return game.status === "live" ? "live" : "pending";
  };
}

// A "void" leg (Kalshi cancelled the market, e.g. the player didn't play) drops out: the other
// legs decide the parlay. All legs void -> "void" (stake returned).
export function parlayState(legs, findGame) {
  const all = legs.map(legState(findGame)), s = all.filter((x) => x !== "void");
  if (all.length && !s.length) return "void";
  if (s.includes("miss")) return "miss";
  if (s.length && s.every((x) => x === "hit")) return "hit";
  return s.some((x) => x !== "pending") ? "live" : "pending";
}

// Progress toward a parlay hitting (0-1): a hit leg counts 1; a live team leg counts .5 if
// leading, .25 if tied; a live prop leg counts its optional `progress`. Any miss busts it.
export function parlayProgress(legs, findGame) {
  legs = legs.filter((l) => legState(findGame)(l) !== "void");
  const st = legs.map(legState(findGame));
  const n = legs.length, hit = st.filter((s) => s === "hit").length, live = st.filter((s) => s === "live").length;
  const bust = st.includes("miss");
  if (!n) return { p: 0, n, hit, live, bust, states: st };
  const one = (l, s) => {
    if (s === "hit") return 1;
    if (s !== "live") return 0;
    if (isProp(l)) return typeof l.progress === "number" ? Math.min(Math.max(l.progress, 0), 0.99) : 0;
    const g = findGame(legGame(l));
    if (!g || !g.score) return 0;
    const t = legTeam(l), us = t === g.away ? g.score[0] : g.score[1], them = t === g.away ? g.score[1] : g.score[0];
    return us > them ? 0.5 : us === them ? 0.25 : 0;
  };
  const p = bust ? 1 : legs.reduce((a, l, i) => a + one(l, st[i]), 0) / n;
  return { p, n, hit, live, bust, states: st };
}

export const parlayProb = (legs, findGame) =>
  legs.reduce((a, l) => {
    if (isProp(l)) return l.result === "void" ? a : a * (l.odds != null ? impliedFromAmerican(l.odds) || 0.5 : 0.5);
    const g = findGame(legGame(l));
    return a * (g ? probFor(g, legTeam(l)) : 0.5);
  }, 1);

// American odds -> decimal payout multiple (stake included).
export const decimalFromAmerican = (o) => (o < 0 ? 1 + 100 / -o : 1 + o / 100);

// Price check for an offered payout on a stake, given the estimated chance p (0-1).
export function verdict(p, stake, payout) {
  if (!(payout > stake) || !(stake > 0)) return null;
  const breakEven = stake / payout;
  const edge = p - breakEven;
  const kind = edge > EDGE_BAND ? "good" : edge < -EDGE_BAND ? "poor" : "fair";
  return { breakEven, edge, kind };
}

// Record for a set of picks; `who(g)` returns the picked team (default: the model's pick).
export function pickRecord(games, who = (g) => g.pick) {
  let h = 0, m = 0, p = 0;
  games.forEach((g) => {
    const t = who(g);
    if (!t) return;
    if (g.status === "final") (winner(g) === t ? h++ : m++);
    else p++;
  });
  return { h, m, p };
}

// Net profit of placed bets: settled hits add payout-cost, misses subtract cost; others count as open.
export function betsNet(bets, findGame) {
  let net = 0, open = 0, won = 0, lost = 0;
  bets.forEach((b) => {
    const s = parlayState(b.legs, findGame);
    if (s === "hit") { net += b.payout - b.cost; won++; }
    else if (s === "miss") { net -= b.cost; lost++; }
    else if (s !== "void") open++;   // all legs void: stake returned, nothing won or lost
  });
  return { net, open, won, lost };
}

/* ---------- suggestions ---------- */

// Three suggested parlays from the games still to play: safest (top 3 favourites),
// medium (top 5 favourites) and long shot (the two likeliest underdogs).
// `adj(prob)` is a learned ranking adjustment in points (see scripts/learn.mjs): favorites in price
// ranges that have beaten their prices rank higher; the underdogs in those games rank lower.
export function suggestParlays(games, adj = () => 0) {
  const open = games.filter((g) => g.status === "upcoming" && g.pick && g.prob != null);
  const favs = open.slice().sort((a, b) => (b.prob + adj(b.prob)) - (a.prob + adj(a.prob)) || b.prob - a.prob);
  const dogs = open
    .filter((g) => g.prob < 75)
    .map((g) => ({ g, team: g.pick === g.away ? g.home : g.away, p: 100 - g.prob, rank: 100 - g.prob - adj(g.prob) }))
    .sort((a, b) => b.rank - a.rank || b.p - a.p);
  const nick = (t) => TEAMS[t] || t;
  const out = [];
  if (favs.length >= 3) {
    const legs = favs.slice(0, 3).map((g) => [g.id, g.pick]);
    out.push({ name: "Safe three", tag: "Safest", legs, note: "The three biggest favorites still to play." });
  }
  if (favs.length >= 5) {
    const legs = favs.slice(0, 5).map((g) => [g.id, g.pick]);
    const extra = favs.slice(3, 5).map((g) => nick(g.pick)).join(" and ");
    out.push({ name: "Five favorites", tag: "Medium", legs, note: `Safe three plus the ${extra}.` });
  }
  if (dogs.length >= 2) {
    const legs = dogs.slice(0, 2).map((d) => [d.g.id, d.team]);
    out.push({
      name: "Underdog swing", tag: "Long shot", legs,
      note: `The two likeliest underdogs: ${dogs.slice(0, 2).map((d) => `${nick(d.team)} ${Math.round(d.p)}%`).join(", ")}. Small stake only.`,
    });
  }
  return out;
}

// Validate bets read from storage or an imported backup; drops anything malformed.
// Legs are normalised to objects: {kind:"team", game, team} or {kind:"prop", game, team, player, bet, result}.
export function cleanLeg(l) {
  if (Array.isArray(l)) return typeof l[0] === "string" && typeof l[1] === "string" ? { kind: "team", game: l[0], team: l[1] } : null;
  if (!l || typeof l !== "object" || typeof l.game !== "string" || typeof l.team !== "string") return null;
  if (l.kind === "prop") {
    if (typeof l.player !== "string" || typeof l.bet !== "string" || !l.player.trim() || !l.bet.trim()) return null;
    return { kind: "prop", game: l.game, team: l.team, player: l.player.slice(0, 60), bet: l.bet.slice(0, 80), result: ["hit", "miss", "void"].includes(l.result) ? l.result : null, ...(typeof l.ticker === "string" ? { ticker: l.ticker.slice(0, 80) } : {}) };
  }
  return { kind: "team", game: l.game, team: l.team };
}

export function cleanBets(list) {
  if (!Array.isArray(list)) return [];
  return list.flatMap((b, i) => {
    if (!b || typeof b !== "object") return [];
    const legs = Array.isArray(b.legs) ? b.legs.map(cleanLeg).filter(Boolean) : [];
    const cost = Number(b.cost), payout = Number(b.payout), season = Number(b.season), week = Number(b.week);
    if (!legs.length || !(cost > 0) || !(payout > 0) || !Number.isInteger(season) || !Number.isInteger(week)) return [];
    return [{
      id: typeof b.id === "string" && b.id ? b.id : `b-import-${i}-${cost}-${payout}`,
      season, week, legs, cost, payout,
      name: typeof b.name === "string" ? b.name.slice(0, 40) : `${legs.length}-leg bet`,
      book: typeof b.book === "string" ? b.book.slice(0, 30) : "",
      placedAt: typeof b.placedAt === "string" ? b.placedAt : null,
      ...(b.paidSet ? { paidSet: true } : {}),
    }];
  });
}

// Suggested moneyline parlays through the week. Each type (Safe three, Five favorites, Underdog
// swing) keeps every version; the latest is re-priced until its first game kicks off, kept once it
// has started, and when it busts a new version ("take 2", ...) is built from games not yet started.
export const PARLAY_TIERS = ["Safe three", "Five favorites", "Underdog swing"];
export function refreshSuggestions(existing = [], games, { now = Date.now(), adj = () => 0 } = {}) {
  const find = (id) => games.find((g) => g.id === id);
  const open = games.map((g) => (g.status === "upcoming" && locked(g, now) ? { ...g, status: "locked" } : g));
  const fresh = suggestParlays(open, adj);
  const started = (p) => p.legs.some(([id]) => { const g = find(id); return !g || locked(g, now); });
  const out = [];
  PARLAY_TIERS.forEach((name) => {
    const mine = existing.filter((p) => p.name === name).sort((a, b) => (a.round || 1) - (b.round || 1));
    const latest = mine[mine.length - 1];
    out.push(...mine.filter((p) => p !== latest || started(p)));
    const busted = latest && started(latest) && parlayState(latest.legs, find) === "miss";
    if (latest && started(latest) && !busted) return;   // in play or won: keep it as is
    const f = fresh.find((p) => p.name === name);
    if (!f) return;   // not enough games left
    const round = busted ? (latest.round || 1) + 1 : latest?.round || 1;
    out.push(round > 1 ? { ...f, round, note: `${f.note} Take ${round}: take ${round - 1} busted.` } : f);
  });
  existing.filter((p) => !PARLAY_TIERS.includes(p.name)).forEach((p) => out.push(p));
  return out;
}

export const gameId =(week, away, home) => `w${week}-${away}-${home}`.toLowerCase();
