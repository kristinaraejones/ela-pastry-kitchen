import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getRankInfo, updatePracticeList, PRACTICE_CAP } from "./progress.js";
import { buildCasePools, MAX_PER_CATEGORY } from "./case-lab.js";
import { createCase, countConsistentSolutions } from "./mystery-engine.js";

const pools = JSON.parse(await readFile(new URL("../data/mystery-pools.json", import.meta.url), "utf8"));

test("rank thresholds and cases-to-next", () => {
  assert.deepEqual(getRankInfo(0), { title: "Rookie", next: "Line Cook", toNext: 1 });
  assert.deepEqual(getRankInfo(4), { title: "Sous Detective", next: "Head Inspector", toNext: 2 });
  assert.deepEqual(getRankInfo(15), { title: "Master Detective", next: null, toNext: 0 });
});

test("practice list: misses move to the end, first-try hits drop off, capped", () => {
  let list = updatePracticeList([], "guard", true);
  list = updatePracticeList(list, "soap", true);
  list = updatePracticeList(list, "Guard", true);
  assert.deepEqual(list, ["soap", "Guard"]);
  list = updatePracticeList(list, "soap", false);
  assert.deepEqual(list, ["Guard"]);
  for (let i = 0; i < 30; i++) list = updatePracticeList(list, `w${i}`, true);
  assert.equal(list.length, PRACTICE_CAP);
  assert.equal(list[list.length - 1], "w29");
});

test("no custom entries leaves the real pools untouched", () => {
  const casePools = buildCasePools(pools, { who: [], where: [] });
  assert.equal(casePools.suspects, pools.suspects);
  assert.equal(casePools.rooms, pools.rooms);
});

test("custom entries take slots, real ones fill the rest, 8 max", () => {
  const casePools = buildCasePools(pools, {
    who: ["Uncle Bob", "Biscuit the Dog", "Chef Kenley"], // a real name is skipped
    where: ["Treehouse"],
  });
  assert.equal(casePools.suspects.length, MAX_PER_CATEGORY);
  const custom = casePools.suspects.filter((s) => s.custom);
  assert.deepEqual(custom.map((s) => s.name), ["Uncle Bob", "Biscuit the Dog"]);
  custom.forEach((s) => assert.ok(s.role && s.quirk && s.color));
  assert.equal(casePools.rooms.length, MAX_PER_CATEGORY);
  assert.ok(casePools.rooms.some((r) => r.name === "Treehouse"));
  assert.equal(new Set(casePools.suspects.map((s) => s.id)).size, MAX_PER_CATEGORY);
  assert.equal(casePools.objects, pools.objects);
});

test("a case built from blended pools is still uniquely solvable", () => {
  for (let i = 0; i < 20; i++) {
    const casePools = buildCasePools(pools, {
      who: ["A", "B", "C", "D"],
      where: ["W", "X", "Y", "Z"],
    });
    const kase = createCase(casePools);
    assert.equal(countConsistentSolutions(casePools, kase.clueQueue), 1);
  }
});
