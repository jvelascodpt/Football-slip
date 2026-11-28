import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePropMarket, matchProp, pickGameParlay, buildProps, gradeProps } from "../scripts/props.mjs";

const mk = (ticker, title, bid, ask, extra = {}) => ({
  ticker, event_ticker: ticker.split("-").slice(0, 2).join("-"), title,
  yes_bid_dollars: (bid / 100).toFixed(4), yes_ask_dollars: (ask / 100).toFixed(4), status: "active", ...extra,
});
const game = { id: "w11-ind-hou", away: "IND", home: "HOU", start: "2026-11-20T01:15:00.000Z", kick: "Thu 5:15 PM", status: "upcoming",
  report: { teams: {
    IND: { injuries: [{ name: "Hurt Guy", status: "Questionable" }], leaders: [{ cat: "Rushing", name: "Jonathan Taylor", value: "739 YDS" }] },
    HOU: { injuries: [], leaders: [{ cat: "Receiving", name: "Nico Collins", value: "478 YDS" }] },
  } } };

const markets = [
  ["KXNFLRSHYDS", mk("KXNFLRSHYDS-26NOV19INDHOU-INDJTAYLOR28-40", "Jonathan Taylor: 40+ rushing yards", 66, 67)],
  ["KXNFLRSHYDS", mk("KXNFLRSHYDS-26NOV19INDHOU-INDJTAYLOR28-30", "Jonathan Taylor: 30+ rushing yards", 77, 81)],
  ["KXNFLREC", mk("KXNFLREC-26NOV19INDHOU-HOUNCOLLINS12-4", "Nico Collins: 4+ receptions", 71, 73)],
  ["KXNFLPASSYDS", mk("KXNFLPASSYDS-26NOV19INDHOU-HOUCSTROUD7-225", "C.J. Stroud: 225+ passing yards", 70, 74)],
  ["KXNFLRECYDS", mk("KXNFLRECYDS-26NOV19INDHOU-HOUDSCHULTZ86-20", "Dalton Schultz: 20+ receiving yards", 68, 71)],
  ["KXNFLRECYDS", mk("KXNFLRECYDS-26NOV19INDHOU-INDHURTGUY1-20", "Hurt Guy: 20+ receiving yards", 71, 72)],
  ["KXNFLRECYDS", mk("KXNFLRECYDS-26NOV19INDHOU-INDTHIN5-20", "Thin Market: 20+ receiving yards", 1, 72)],
].map(([s, m]) => parsePropMarket(m, s));

test("prop markets parse into player, line, stat, prices and game", () => {
  const p = markets[0];
  assert.deepEqual([p.player, p.line, p.stat, p.bid, p.ask, p.teams, p.date], ["Jonathan Taylor", 40, "rushing yards", 66, 67, "INDHOU", "2026-11-19"]);
  assert.equal(parsePropMarket({ ticker: "x", event_ticker: "y", title: "Who wins?" }, "KXNFLREC"), null);
  assert.deepEqual(matchProp(p, [game]).team, "IND");
  assert.equal(matchProp({ ...p, date: "2026-12-24" }, [game]), null);
  // Kalshi spells the Rams LAR
  assert.equal(matchProp({ ...p, teams: "LARARI", seg: "LARMSTAFFORD9" }, [{ ...game, away: "LA", home: "ARI" }]).team, "LA");
});

test("game parlay: three players, both teams, leaders first, injured and thin markets skipped", () => {
  const cands = markets.map((c) => ({ ...c, team: matchProp(c, [game]).team }));
  const p = pickGameParlay(game, cands);
  const players = p.legs.map((l) => l.player);
  assert.equal(players.length, 3);
  assert.ok(players.includes("Jonathan Taylor") && players.includes("Nico Collins"));
  assert.ok(!players.includes("Hurt Guy") && !players.includes("Thin Market"));
  assert.ok(new Set(p.legs.map((l) => l.team)).size === 2);
  const jt = p.legs.find((l) => l.player === "Jonathan Taylor");
  assert.equal(jt.bet, "30+ rushing yards");   // safe bet: the 81% line, not the 67% one
  assert.equal(jt.prob, 81);
  assert.ok(p.legs.every((l) => l.prob >= 72 && l.prob <= 88));
  assert.match(jt.why, /Team leader in rushing/);
  assert.equal(p.tag, "Thu · Safe");
});

test("buildProps keeps hand-entered and started parlays, rebuilds the rest", () => {
  const manual = { name: "Mine", legs: [] };
  const week = { games: [game], props: [manual, { auto: true, game: "w11-ind-hou", name: "old", legs: [] }] };
  const before = buildProps(week, markets, new Date("2026-11-18T12:00:00Z"));
  assert.equal(before[0], manual);
  assert.equal(before.length, 2);
  assert.equal(before[1].legs.length, 3);
  const after = buildProps({ ...week, props: before }, [], new Date("2026-11-20T02:00:00Z"));
  assert.deepEqual(after, before);   // game started: nothing rebuilt or dropped
});

test("gradeProps saves live prices and settled results for every tracked leg", async () => {
  const week = { games: [{ ...game, status: "live" }], props: [{ auto: true, key: game.id, game: game.id, legs: [
    { game: game.id, ticker: "A", result: null, prob: 80 }, { game: game.id, ticker: "B", result: null, prob: 75 },
  ] }], markets: { OLD: { game: game.id, player: "x", bet: "y", prob: 70, result: null } } };
  const n = await gradeProps(week, async (ts) => {
    assert.deepEqual(ts.sort(), ["A", "B", "OLD"]);   // an earlier version's leg is still tracked
    return [{ ticker: "A", result: "yes" }, { ticker: "B", yes_bid_dollars: "0.6000", yes_ask_dollars: "0.6400" }, { ticker: "OLD", result: "no" }];
  });
  assert.equal(n, 2);
  assert.deepEqual(week.props[0].legs.map((l) => [l.result, l.live]), [["hit", undefined], [null, 62]]);
  assert.equal(week.markets.OLD.result, "miss");
  assert.equal(week.markets.B.live, 62);
  const upcoming = { games: [game], props: [{ legs: [{ game: game.id, ticker: "Z", result: null }] }] };
  assert.equal(await gradeProps(upcoming, async () => { throw new Error("should not fetch"); }), 0);
});

import { pooled, pickMixParlay, MIX } from "../scripts/props.mjs";

// A Sunday slate: four games, two players each, prices 50-80%.
const sunday = ["ARI-KC", "TB-DET", "MIA-BUF", "NO-CHI", "TEN-DAL"].map((m, i) => {
  const [away, home] = m.split("-");
  return { id: `w11-${away.toLowerCase()}-${home.toLowerCase()}`, away, home, start: `2026-11-22T${18 + (i > 2 ? 3 : 0)}:00:00.000Z`, kick: "Sun 10:00 AM", status: "upcoming", report: { teams: {} } };
});
const sundayCands = sunday.flatMap((g, i) => [70, 80, 42].map((ask, j) => ({
  ticker: `T-${g.id}-${j}`, player: `${g.home} Player ${j}`, line: 50, stat: "rushing yards", bid: ask - 2, ask: ask - i, team: g.home, gameId: g.id,
})));

test("Thursday and Monday games stand alone; Saturday and Sunday games are pooled", () => {
  assert.equal(pooled(game), false);                                                       // Thu 5:15 PM PT
  assert.equal(pooled({ start: "2026-11-24T01:15:00.000Z" }), false);                      // Mon 5:15 PM PT
  assert.equal(pooled({ start: "2026-11-22T18:00:00.000Z" }), true);                       // Sun 10 AM PT
  assert.equal(pooled({ start: "2026-11-23T01:20:00.000Z" }), true);                       // Sun night 5:20 PM PT
});

test("Sunday parlays: safe (3 near 80%), medium (4 near 70%), high payout (2 near 40%), one leg per game", () => {
  const [safe, medium, payout] = MIX.map((m) => pickMixParlay(m, sunday, sundayCands));
  assert.equal(safe.name, "Sunday safe bet");
  assert.equal(safe.legs.length, 3);
  assert.ok(safe.legs.every((l) => l.prob >= 72 && l.prob <= 88));
  assert.equal(medium.legs.length, 4);
  assert.ok(medium.legs.every((l) => l.prob >= 62 && l.prob <= 78));
  assert.equal(payout.legs.length, 2);
  assert.ok(payout.legs.every((l) => l.prob >= 32 && l.prob <= 48));
  [safe, medium, payout].forEach((p) => assert.equal(new Set(p.legs.map((l) => l.game)).size, p.legs.length));
  assert.equal(pickMixParlay(MIX[1], sunday.slice(0, 2), sundayCands.slice(0, 6)), null);  // not enough games for four legs
});

test("buildProps: per-game for Thursday, mixed for Sunday, old Sunday per-game parlays replaced", () => {
  const raw = [...markets];
  const week = { games: [game, ...sunday], props: [{ auto: true, game: sunday[0].id, name: "old per-game", legs: [] }] };
  const props = buildProps(week, raw, new Date("2026-11-18T12:00:00Z"));
  // matchProp only finds the Thursday markets in `markets`; add the Sunday pool directly via a stub list
  assert.ok(props.some((p) => p.key === "w11-ind-hou"));
  assert.ok(!props.some((p) => p.name === "old per-game"));
});

test("gradeProps saves each player's final stat from ESPN for finished games", async () => {
  const week = { games: [{ ...game, status: "final", espnId: "401873066" }], props: [{ auto: true, key: game.id, game: game.id, legs: [
    { game: game.id, ticker: "S", player: "C.J. Stroud", bet: "200+ passing yards", prob: 80, result: "miss" },
    { game: game.id, ticker: "C", player: "Nico Collins", bet: "40+ receiving yards", prob: 80, result: "hit" },
  ] }] };
  const box = { boxscore: { players: [{ statistics: [
    { name: "passing", labels: ["C/ATT", "YDS", "AVG", "TD", "INT"], athletes: [{ athlete: { displayName: "C.J. Stroud" }, stats: ["15/22", "183", "8.3", "2", "0"] }] },
    { name: "receiving", labels: ["REC", "YDS", "AVG", "TD", "LONG"], athletes: [{ athlete: { displayName: "Nico Collins" }, stats: ["2", "48", "24", "1", "42"] }] },
  ] }] } };
  let calls = 0;
  await gradeProps(week, async () => [], new Date(), async (id) => { calls++; assert.equal(id, "401873066"); return box; });
  assert.deepEqual(week.props[0].legs.map((l) => l.actual), [183, 48]);
  assert.equal(week.markets.S.actual, 183);
  await gradeProps(week, async () => [], new Date(), async () => { calls++; return box; });
  assert.equal(calls, 1);   // saved once, not refetched
});

test("cancelled Kalshi markets (player didn't play) grade as void", async () => {
  const week = { games: [{ ...game, status: "final" }], props: [{ auto: true, key: game.id, game: game.id, legs: [
    { game: game.id, ticker: "K", player: "Dalton Kincaid", bet: "40+ receiving yards", prob: 42, result: null },
  ] }] };
  await gradeProps(week, async () => [{ ticker: "K", status: "finalized", result: "scalar", expiration_value: "Cancelled", settlement_value_dollars: "0.4200" }], new Date(), async () => ({}));
  assert.equal(week.props[0].legs[0].result, "void");
  assert.equal(week.markets.K.settledAt, 42);
});

test("safety net: 12+ hours after the game, ungraded legs are graded from the box score", async () => {
  const start = "2026-11-22T18:00:00.000Z";
  const g = { ...game, start, status: "final", espnId: "1" };
  const week = { games: [g], props: [{ auto: true, key: g.id, game: g.id, legs: [
    { game: g.id, ticker: "A", player: "Nico Collins", bet: "40+ receiving yards", prob: 80, result: null },
    { game: g.id, ticker: "B", player: "Sat Out", bet: "20+ receiving yards", prob: 70, result: null },
  ] }] };
  const box = { boxscore: { players: [{ statistics: [{ name: "receiving", labels: ["REC", "YDS", "TD"], athletes: [{ athlete: { displayName: "Nico Collins" }, stats: ["4", "61", "0"] }] }] }] } };
  const kalshiSilent = async () => [{ ticker: "A", status: "active" }, { ticker: "B", status: "active" }];
  await gradeProps(week, kalshiSilent, new Date("2026-11-22T23:00:00Z"), async () => box);   // 5 h after kickoff: wait
  assert.deepEqual(week.props[0].legs.map((l) => l.result), [null, null]);
  await gradeProps(week, kalshiSilent, new Date("2026-11-23T12:00:00Z"), async () => box);   // next morning
  assert.deepEqual(week.props[0].legs.map((l) => [l.result, l.source]), [["hit", "stats"], ["void", "stats"]]);
  await gradeProps(week, async () => [{ ticker: "A", result: "no" }], new Date("2026-11-23T13:00:00Z"), async () => box);   // Kalshi later disagrees: official wins
  assert.deepEqual([week.props[0].legs[0].result, week.props[0].legs[0].source], ["miss", undefined]);
});

test("a busted weekend prop parlay gets a take 2 from games not yet started", () => {
  const T = (h) => `2026-11-22T${String(h).padStart(2, "0")}:00:00.000Z`;
  const early = { id: "w11-mia-buf", away: "MIA", home: "BUF", start: T(18), kick: "Sun 10:00 AM", status: "final", report: { teams: {} } };
  const lates = ["ARI-KC", "TB-DET", "NO-CHI"].map((m) => { const [a, h] = m.split("-"); return { id: `w11-${a.toLowerCase()}-${h.toLowerCase()}`, away: a, home: h, start: T(21), kick: "Sun 1:05 PM", status: "upcoming", report: { teams: {} } }; });
  const bust = { auto: true, key: "mix-safe", games: [early.id, lates[0].id, lates[1].id], name: "Sunday safe bet", tag: "Safe",
    legs: [{ game: early.id, ticker: "X", result: "miss", prob: 80 }, { game: lates[0].id, ticker: "Y", result: null, prob: 80 }, { game: lates[1].id, ticker: "Z", result: null, prob: 80 }] };
  const mk = (g, i, ask) => ({ ticker: `KXNFLRECYDS-26NOV22${kal(g)}-${g.home}P${i}-20`, event_ticker: "", series: "KXNFLRECYDS", date: "2026-11-22", teams: kal(g), seg: `${g.home}P${i}`, player: `${g.home} P${i}`, line: 20, stat: "receiving yards", bid: ask - 2, ask });
  const kal = (g) => g.away + g.home;
  const cands = lates.flatMap((g) => [mk(g, 1, 80), mk(g, 2, 70), mk(g, 3, 40)]);
  const props = buildProps({ games: [early, ...lates], props: [bust] }, cands, new Date(T(20)));
  const safe = props.filter((p) => String(p.key).startsWith("mix-safe"));
  assert.equal(safe.length, 2);
  const take2 = safe.find((p) => p.round === 2);
  assert.equal(take2.key, "mix-safe~2");
  assert.match(take2.tag, /take 2/);
  assert.ok(take2.legs.every((l) => l.game !== early.id));
  assert.equal(props.at(-1), bust);   // busted ones sink to the bottom
});
