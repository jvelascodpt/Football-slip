import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEspn, parseKalshi, parseOddsApi, resultsByTeam, kalshiFor } from "../scripts/sources.mjs";
import { buildWeek, applyScores, fmtKick, fmtUpdated, estimate } from "../scripts/build.mjs";

const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8"));
const w10 = parseEspn(fx("espn-2026-w10.json"));
const w9 = parseEspn(fx("espn-2026-w9.json"));
const kalshi = parseKalshi(fx("kalshi-open.json"));

test("ESPN parsing maps team codes, status, scores and moneylines", () => {
  assert.equal(w10.length, 14);
  const kc = w10.find((g) => g.away === "KC");
  assert.equal(kc.home, "ATL");
  assert.equal(kc.status, "upcoming");
  assert.deepEqual(kc.ml, ["-175", "+145"]);
  assert.deepEqual(kc.record, ["6-2", "3-6"]);
  const was = w10.find((g) => g.away === "WAS");
  assert.equal(was.status, "final");
  assert.deepEqual(was.score, [24, 21]);
  const live = w10.find((g) => g.away === "NE");
  assert.equal(live.status, "live");
  assert.match(live.live, /qtr/);
  assert.ok(w10.some((g) => g.away === "LA" && g.home === "ARI"));
  assert.ok(w10.some((g) => g.away === "JAC"));
});

test("Kalshi parsing groups both teams per game and matches by date", () => {
  const pitcin = kalshi.find((k) => k.prices.PIT != null && k.prices.CIN != null);
  assert.equal(pitcin.date, "2026-11-15");
  const g = w10.find((x) => x.away === "PIT");
  assert.deepEqual(kalshiFor(g, kalshi), [pitcin.prices.PIT, pitcin.prices.CIN]);
  // A game the following week between the same teams must not match.
  assert.equal(kalshiFor({ ...g, start: "2026-12-20T18:00:00Z" }, kalshi), null);
});

test("The Odds API parsing and multi-book consensus wins over a single book", () => {
  const odds = parseOddsApi([{
    commence_time: "2026-11-15T18:00:00Z", home_team: "Atlanta Falcons", away_team: "Kansas City Chiefs",
    bookmakers: [
      { markets: [{ key: "h2h", outcomes: [{ name: "Kansas City Chiefs", price: -150 }, { name: "Atlanta Falcons", price: 130 }] }] },
      { markets: [{ key: "h2h", outcomes: [{ name: "Kansas City Chiefs", price: -160 }, { name: "Atlanta Falcons", price: 135 }] }] },
    ],
  }]);
  assert.equal(odds[0].away, "KC");
  const kc = w10.find((g) => g.away === "KC");
  const e = estimate(kc, { odds });
  assert.equal(e.source, "2 sportsbooks");
  assert.ok(e.p > 0.58 && e.p < 0.61);
  assert.equal(estimate(kc, {}).source, "DraftKings");
});

test("buildWeek: picks, tiers input, notes, parlays; started games get no pick", () => {
  const now = new Date("2026-11-15T16:00:00Z");
  const w = buildWeek({ season: 2026, week: 10, games: w10, last: resultsByTeam(w9), kalshi, now });
  assert.equal(w.games.length, 14);
  const kc = w.games.find((g) => g.id === "w10-kc-atl");
  assert.equal(kc.pick, "KC");
  assert.equal(kc.prob, 61);
  assert.equal(kc.kick, "Sun 10:00 AM");
  assert.match(kc.note, /Chiefs beat the Jets 35-12/);
  assert.match(kc.note, /Falcons lost to the Bengals 34-17/);
  const ne = w.games.find((g) => g.id === "w10-ne-det");
  assert.equal(ne.pick, null);
  assert.equal(w.parlays.length, 3);
  assert.ok(w.parlays.every((p) => p.legs.every(([id]) => w.games.find((g) => g.id === id).status === "upcoming")));
  assert.deepEqual(w.tickets, []);
});

test("buildWeek refresh keeps picks for started games and keeps placed bets", () => {
  const before = new Date("2026-11-10T16:00:00Z");
  const earlier = buildWeek({ season: 2026, week: 10, games: w10.map((g) => ({ ...g, status: "upcoming", score: undefined, live: undefined })), now: before });
  earlier.tickets = [{ id: "t1", name: "x", legs: [["w10-kc-atl", "KC"]], cost: 10, payout: 20 }];
  const ne = earlier.games.find((g) => g.id === "w10-ne-det");
  ne.note = "hand edited";
  const refreshed = buildWeek({ season: 2026, week: 10, games: w10, existing: earlier, now: new Date("2026-11-15T16:00:00Z") });
  const ne2 = refreshed.games.find((g) => g.id === "w10-ne-det");
  assert.equal(ne2.note, "hand edited");
  assert.equal(ne2.pick, ne.pick);
  assert.equal(ne2.status, "live");
  assert.equal(refreshed.tickets.length, 1);
  // A suggested parlay whose game has started (and hasn't busted) is kept, not replaced.
  const kept = { name: "Safe three", legs: [["w10-ne-det", "DET"]] };
  earlier.parlays = [kept];
  const r2 = buildWeek({ season: 2026, week: 10, games: w10, existing: earlier, now: new Date("2026-11-15T16:00:00Z") });
  assert.deepEqual(r2.parlays.filter((p) => p.name === "Safe three"), [kept]);
});

test("applyScores fills in finals", () => {
  const week = { week: 10, games: [{ id: "w10-was-nyg", status: "upcoming" }, { id: "w10-kc-atl", status: "upcoming" }] };
  assert.equal(applyScores(week, w10), 1);
  assert.deepEqual(week.games[0].score, [24, 21]);
  assert.equal(week.games[0].status, "final");
  assert.equal(applyScores(week, w10), 0);
});

test("time formatting in Pacific time", () => {
  assert.equal(fmtKick("2026-11-16T01:20:00Z"), "Sun 5:20 PM");
  assert.equal(fmtUpdated(new Date("2026-11-15T16:00:00Z")), "Sun Nov 15, 8:00 AM PT");
});

test("ESPN game info: spread, total, moneylines, stadium and weather", () => {
  const ev = (over) => ({ events: [{ date: "2026-11-22T18:00Z", status: { type: { state: "pre" } }, weather: { displayValue: "Mostly sunny", temperature: 48 }, competitions: [{
    venue: { fullName: "Soldier Field", address: { city: "Chicago" }, indoor: false, ...over },
    competitors: [{ homeAway: "away", team: { abbreviation: "NO" } }, { homeAway: "home", team: { abbreviation: "CHI" } }],
    odds: [{ provider: { name: "DraftKings" }, details: "CHI -11.5", overUnder: 48.5, moneyline: { away: { close: { odds: "+500" } }, home: { close: { odds: "-700" } } } }],
  }] }] });
  const [g] = parseEspn(ev({}));
  assert.deepEqual(g.info, { spread: "CHI -11.5", total: 48.5, mlAway: "+500", mlHome: "-700", venue: "Soldier Field", city: "Chicago", weather: "48° Mostly sunny" });
  assert.equal(parseEspn(ev({ indoor: true }))[0].info.weather, "Indoors");
});

test("refresh keeps the line from before kickoff and keeps scouting notes and props", () => {
  const pre = w10.map((g) => ({ ...g, status: "upcoming", score: undefined, live: undefined, info: { spread: "X -3", venue: "Old" } }));
  const earlier = buildWeek({ season: 2026, week: 10, games: pre, now: new Date("2026-11-10T16:00:00Z") });
  earlier.games.find((g) => g.id === "w10-ne-det").news = { NE: { s: "a", w: "b" } };
  earlier.props = [{ name: "P", legs: [] }];
  const after = buildWeek({ season: 2026, week: 10, games: w10.map((g) => ({ ...g, info: { venue: "New" } })), existing: earlier, now: new Date("2026-11-15T16:00:00Z") });
  const ne = after.games.find((g) => g.id === "w10-ne-det");
  assert.equal(ne.info.spread, "X -3");
  assert.equal(ne.info.venue, "New");
  assert.deepEqual(ne.news, { NE: { s: "a", w: "b" } });
  assert.equal(after.props.length, 1);
});

import { applyLiveScoreboard, liveText } from "../js/core.js";

test("live scoreboard updates game cards without touching picks", () => {
  const raw = fx("espn-2026-w10.json");
  const week = { week: 10, games: [
    { id: "w10-ne-det", away: "NE", home: "DET", pick: "DET", prob: 58, status: "upcoming" },
    { id: "w10-kc-atl", away: "KC", home: "ATL", pick: "KC", prob: 62, status: "upcoming" },
    { id: "w10-was-nyg", away: "WAS", home: "NYG", pick: null, prob: null, status: "upcoming" } ] };
  assert.equal(applyLiveScoreboard([week], raw), 2);
  assert.equal(week.games[0].status, "live");
  assert.equal(week.games[0].pick, "DET");
  assert.equal(week.games[1].status, "upcoming");
  assert.equal(week.games[2].status, "final");
  assert.equal(applyLiveScoreboard([week], raw), 0);
  assert.equal(applyLiveScoreboard([{ week: 9, games: [] }], raw), 0);
  assert.equal(liveText("Halftime"), "Halftime");
  assert.equal(liveText("0:03 - 2nd"), "2nd qtr 0:03");
});

import { buildDue, nextBuildAt } from "../scripts/build.mjs";

test("next week is due from Tuesday 5 AM PT after the last game, once every game is final", () => {
  const wk = { week: 12, games: [{ start: "2026-11-26T21:30Z", status: "final" }, { start: "2026-12-01T01:15Z", status: "final" }] };
  assert.equal(nextBuildAt(wk).toISOString(), "2026-12-01T13:00:00.000Z");
  assert.equal(buildDue(wk, new Date("2026-12-01T12:59Z")), false);
  assert.equal(buildDue(wk, new Date("2026-12-01T19:34Z")), true);
  assert.equal(buildDue(wk, new Date("2026-12-03T02:00Z")), true);
  wk.games[1].status = "live";
  assert.equal(buildDue(wk, new Date("2026-12-01T19:34Z")), false);
  // A Monday game that ends after midnight UTC still waits for Tuesday 5 AM PT.
  const late = { week: 5, games: [{ start: "2026-10-06T00:15Z", status: "final" }] };
  assert.equal(nextBuildAt(late).toISOString(), "2026-10-06T13:00:00.000Z");
});
