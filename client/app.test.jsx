// @vitest-environment jsdom
import React from "react";
import { it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  within,
} from "@testing-library/react";
import { App } from "./app";
import {
  types,
  videoId,
  format,
  parseTime,
  validateEvents,
} from "./shared.mjs";
const events = types.map((type, i) => ({
  type,
  time: i * 5,
  player: "Blue",
  note: type + " detail",
}));
const m = {
  id: "test123",
  source: "hQEssB9-AB8",
  title: "Test",
  start: 60,
  duration: 60,
  mode: "reviewed",
  events,
  original: events.slice(0, 3),
};
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, opts) => ({
      ok: true,
      json: async () =>
        opts.method === "PUT"
          ? { ...m, events: JSON.parse(opts.body).events }
          : [m],
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("opens a match, filters, seeks and switches to estimates", async () => {
  const { container } = render(<App />);
  fireEvent.click(await screen.findByText("Review"));
  fireEvent.click(screen.getByText("Tackles"));
  expect(container.querySelectorAll(".entry")).toHaveLength(1);
  fireEvent.click(screen.getByText("Tackle detail"));
  expect(container.querySelector("video").currentTime).toBe(10);
  expect(container.querySelector(".time").textContent).toContain("01:10");
  fireEvent.click(screen.getByText("Clear filter"));
  fireEvent.click(screen.getByText("Reviewed"));
  fireEvent.click(screen.getByText("Original tags"));
  expect(container.querySelectorAll(".entry")).toHaveLength(3);
});
it("tags a goal at the correct absolute time", async () => {
  render(<App />);
  fireEvent.click(await screen.findByText("Review"));
  fireEvent.click(await screen.findByText("Add event"));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByRole("combobox"), { target: { value: "Goal" } });
  fireEvent.change(dialog.getByLabelText("Video time"), {
    target: { value: "01:47" },
  });
  fireEvent.click(dialog.getByText("Save event"));
  await screen.findByText("7 events");
  expect(JSON.parse(fetch.mock.calls[1][1].body).events.at(-1)).toMatchObject({
    time: 47,
    type: "Goal",
  });
});
it("offers a full match and a bounded clip", async () => {
  render(<App />);
  await screen.findByText("Test");
  expect(screen.getByLabelText("Video URL").value).toBe("");
  expect(screen.getByText("Analyse full video")).toBeTruthy();
  fireEvent.click(screen.getByText("Time range"));
  expect(screen.getByLabelText("End time").value).toBe("");
});
it("validates links, time bounds and categories", () => {
  expect(videoId("https://youtu.be/hQEssB9-AB8?t=60")).toBe(m.source);
  expect(() => videoId("https://fake.example/watch?v=hQEssB9-AB8")).toThrow();
  expect(parseTime(format(5403))).toBe(5403);
  expect(() => validateEvents([{ ...events[0], time: 60 }], 60)).toThrow();
  expect(validateEvents(events, 60)).toHaveLength(6);
});

it("submits the entire recording even when a link contains a start timestamp", async () => {
  render(<App />);
  await screen.findByText("Review");
  const url = "https://youtu.be/ABCDEFGHIJK?t=150";
  fireEvent.change(screen.getByLabelText("Video URL"), {
    target: { value: url },
  });
  fetch.mockResolvedValueOnce({
    ok: false,
    json: async () => ({ error: "Submission checked" }),
  });
  fireEvent.click(screen.getByText("Analyse full video"));
  await screen.findByText("Submission checked");
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
    url,
    start: 0,
    end: null,
    mode: "local",
  });
});
it("accepts a recording without requiring a YouTube link", async () => {
  render(<App />);
  await screen.findByText("Review");
  fireEvent.click(screen.getByText("Upload video"));
  const file = new File(["data"], "Clubs season.mp4", { type: "video/mp4" });
  fireEvent.change(screen.getByLabelText("Choose video file"), {
    target: { files: [file] },
  });
  expect(screen.getByText("Clubs season.mp4")).toBeTruthy();
  expect(screen.queryByLabelText("Video URL")).toBeNull();
  expect(screen.getByText("Analyse full video")).toBeTruthy();
});
it("submits the entered start and end times without a separate toggle", async () => {
  render(<App />);
  await screen.findByText("Review");
  fireEvent.change(screen.getByLabelText("Video URL"), {
    target: { value: "https://youtu.be/ABCDEFGHIJK" },
  });
  fireEvent.change(screen.getByLabelText("Start time"), {
    target: { value: "1:00" },
  });
  fireEvent.change(screen.getByLabelText("End time"), {
    target: { value: "00:02:00" },
  });
  expect(screen.getByText("Clip duration · 01:00")).toBeTruthy();
  fetch.mockResolvedValueOnce({
    ok: false,
    json: async () => ({ error: "Submission checked" }),
  });
  fireEvent.click(screen.getByText("Analyse time range"));
  await screen.findByText("Submission checked");
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({
    start: 60,
    end: 120,
  });
});
it("rejects reversed times and clears both fields for full video on uploads", async () => {
  render(<App />);
  await screen.findByText("Review");
  fireEvent.click(screen.getByText("Upload video"));
  fireEvent.change(screen.getByLabelText("Choose video file"), {
    target: { files: [new File(["data"], "test.mp4")] },
  });
  const start = screen.getByLabelText("Start time"),
    end = screen.getByLabelText("End time");
  fireEvent.change(start, { target: { value: "01:05:00" } });
  fireEvent.change(end, { target: { value: "00:05:00" } });
  fireEvent.click(screen.getByText("Analyse time range"));
  expect(screen.getByRole("alert").textContent).toMatch(/later than start/);
  fireEvent.click(screen.getByText("Full video"));
  expect([start.value, end.value]).toEqual(["", ""]);
  expect(screen.getByText("Analyse full video")).toBeTruthy();
  expect(Number.isNaN(parseTime("01:75:23"))).toBe(true);
});

it("opens calibration, selects a player, toggles overlays and returns to events", async () => {
  render(<App />);
  fireEvent.click(await screen.findByText("Review"));
  const frame = {
    people: [
      { id: 7, kit: "light", box: [20, 20, 14, 30], xy: [14, 32], score: 0.9 },
    ],
    method: "Field lines",
    H: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  };
  fetch
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        frames: [frame],
        lines: [
          [
            [0, 0],
            [105, 0],
          ],
        ],
        start: 0,
        fps: 5,
        done: true,
      }),
    });
  fireEvent.click(screen.getByText("Detection & calibration"));
  await screen.findByText("Field lines");
  expect(fetch.mock.calls[1][0]).toBe("/api/preview/test123/0");
  const overlay = screen.getByLabelText("Player detection overlay");
  expect(overlay.querySelector("polyline")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Pitch lines"));
  expect(overlay.querySelector("polyline")).toBeNull();
  const pitch = screen.getByLabelText("Tactical pitch map");
  fireEvent.click(within(pitch).getByText("7"));
  expect(screen.getByText(/14.0, 32.0 m/)).toBeTruthy();
  fireEvent.click(screen.getByText("Match events"));
  expect(screen.getByText("Tackle detail")).toBeTruthy();
});

import { windowPlayers, combineWindows, density, width } from "./heat.mjs";

function samples(start = 0) {
  return {
    start,
    done: true,
    fps: 5,
    lines: [],
    frames: Array.from({ length: 10 }, (_, i) => ({
      H: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      hud: "SINGH #10",
      people: [
        {
          id: 1,
          marker: "yellow",
          kit: "dark",
          badge: true,
          xy: [30, 50],
          score: 0.9,
          box: [120, 100, 25, 34],
        },
        {
          id: 2,
          marker: "blue",
          kit: "dark",
          xy: [10, 20],
          score: 0.9,
          box: [100, 100, 25, 34],
        },
        {
          id: 3,
          kit: "light",
          xy: [40, 30],
          score: 0.9,
          box: [150, 100, 25, 34],
        },
      ],
    })),
  };
}
it("requires repeated marker and HUD evidence and counts each mapped frame once", () => {
  const a = samples();
  a.frames[0].H = null;
  a.frames[1].people[0].xy = null;
  a.frames[4].people.push({ ...a.frames[4].people[1], id: 4 });
  a.frames[5].people[0].marker = "blue";
  const rows = windowPlayers(a);
  expect(rows.find((r) => r.hud === "SINGH #10").points.length).toBe(8);
  expect(rows.find((r) => r.key === "dark-blue").points.length).toBe(9);
  const b = samples(60);
  b.frames.forEach((f) => {
    delete f.people[0].badge;
  });
  const other = windowPlayers(b);
  expect(other.some((p) => p.hud)).toBe(false);
  const combined = combineWindows([rows, other]);
  expect(combined.filter((r) => r.team === "light")).toHaveLength(2);
  expect(combined.find((r) => r.key === "dark-yellow").points).toHaveLength(18);
  const grid = density([
    [0, 0],
    [0, 0],
    [105, 68],
  ]);
  expect(grid[0]).toBe(1);
  expect(grid[width * 80 + 100]).toBe(0);
  expect(grid.at(-1)).toBeLessThan(1);
});
it("separates identities when a tracker ID changes colour", () => {
  const data = samples();
  data.frames.forEach((f, i) => {
    f.people = f.people.slice(0, 1);
    if (i >= 5) f.people[0].marker = "purple";
  });
  const rows = windowPlayers(data);
  expect(rows.map((r) => r.marker)).toEqual(["yellow", "purple"]);
  expect(rows.reduce((n, r) => n + r.points.length, 0)).toBeLessThan(10);
});
it("reviews both teams, combines the full range, renames and locates a player", async () => {
  let match = { ...m, duration: 72 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, opts) => ({
      ok: true,
      json: async () => {
        if (path.endsWith("/player")) {
          const { key, name } = JSON.parse(opts.body);
          match = { ...match, playerNames: { [key]: name } };
          return match;
        }
        if (path.includes("/preview/"))
          return opts.method === "POST"
            ? { ok: true }
            : samples(Number(path.match(/\/(\d+)\?/)[1]));
        return [match];
      },
    })),
  );
  const { container } = render(<App />);
  fireEvent.click(await screen.findByText("Review"));
  fireEvent.click(screen.getByRole("button", { name: "Player heatmaps" }));
  await screen.findByText("SINGH #10");
  expect(container.querySelectorAll(".heatGrid canvas")).toHaveLength(2);
  fireEvent.click(screen.getByText("White team"));
  expect(screen.getByText(/Track 3 · 01:00/)).toBeTruthy();
  fireEvent.click(screen.getByText("Black team"));
  fireEvent.click(screen.getByText("Scan full video"));
  await screen.findByText("01:00 – 02:12", { selector: ".heatRange strong" });
  expect(screen.getAllByText("4.0 s mapped")).toHaveLength(2);
  fireEvent.click(screen.getByTitle("Edit name for Blue marker"));
  fireEvent.change(screen.getByLabelText("Player name"), {
    target: { value: "Leo" },
  });
  fireEvent.click(screen.getByLabelText("Save player name"));
  await screen.findByText("Leo");
  fireEvent.click(screen.getByTitle("Show Leo in video"));
  await screen.findByText(/Track 2 · 10.0, 20.0 m/);
  expect(container.querySelector("video").currentTime).toBe(0);
});

it("displays FC Clubs performance ratings, filters teams, switches stat categories and renames players", async () => {
  const playerStats = {
    version: 1,
    mapped: 300,
    duration: 60,
    markedTeams: ["dark"],
    keeperTeams: { cyan: "dark", violet: "light" },
    attackDir: { dark: -1, light: 1 },
    motmKey: "dark-purple",
    lines: [
      [
        [0, 0],
        [105, 0],
      ],
    ],
    teams: {
      dark: {
        possessionPct: 55,
        goals: 1,
        assists: 1,
        shots: 2,
        shotsOnTarget: 1,
        passesCompleted: 9,
        passesAttempted: 10,
        passAccuracy: 90,
        dribbles: 4,
        tackles: 2,
        interceptions: 3,
        distance: 2600,
        avgRating: 7.4,
        playerCount: 2,
        totalTracks: 2,
        hasMarkers: true,
        motmKey: "dark-purple",
      },
      light: {
        possessionPct: 45,
        goals: 0,
        assists: 0,
        shots: 1,
        shotsOnTarget: 0,
        passesCompleted: 5,
        passesAttempted: 7,
        passAccuracy: 71,
        dribbles: 2,
        tackles: 1,
        interceptions: 1,
        distance: 2400,
        avgRating: 6.4,
        playerCount: 1,
        totalTracks: 1,
        hasMarkers: false,
        motmKey: "light-0-1",
      },
    },
    players: [
      {
        key: "dark-purple",
        team: "dark",
        rawKit: "dark",
        marker: "purple",
        keeper: false,
        hud: null,
        tag: null,
        sampleTime: 5.0,
        sampleId: 4,
        position: "CDM",
        seconds: 56.0,
        distance: 310.0,
        topSpeed: 31.4,
        sprints: 4,
        avgPos: [68, 42],
        points: [[68, 42]],
        touches: 6,
        possessionSeconds: 6.2,
        passesCompleted: 5,
        passesAttempted: 5,
        passAccuracy: 100,
        passesReceived: 3,
        passDistance: 74,
        avgPassLength: 14.8,
        longPasses: 1,
        progressivePasses: 2,
        keyPasses: 1,
        dribbles: 2,
        dribblesUnderPressure: 1,
        carryDistance: 14.2,
        progressiveCarries: 1,
        tackles: 1,
        interceptions: 2,
        possessionsWon: 3,
        turnovers: 0,
        dispossessed: 0,
        shots: 1,
        shotsOnTarget: 1,
        goals: 1,
        assists: 0,
        passMap: [[70, 40, 52, 34, 1, 5.1]],
        passTargets: [{ key: "dark-yellow", count: 3 }],
        moments: [
          {
            time: 5.1,
            type: "Pass",
            toKey: "dark-yellow",
            distance: 18,
            note: "Pass",
          },
        ],
        rating: 8.9,
        ratingBreakdown: {
          base: 6.0,
          attacking: 1.65,
          passing: 1.15,
          dribbling: 0.48,
          defending: 0.85,
          activity: 0.28,
          discipline: 0,
        },
      },
      {
        key: "dark-yellow",
        team: "dark",
        rawKit: "dark",
        marker: "yellow",
        keeper: false,
        hud: "SINGH #10",
        tag: null,
        sampleTime: 9.8,
        sampleId: 35,
        position: "CAM",
        seconds: 52.0,
        distance: 290.0,
        topSpeed: 30.2,
        sprints: 3,
        avgPos: [52, 34],
        points: [[52, 34]],
        touches: 4,
        possessionSeconds: 3.1,
        passesCompleted: 4,
        passesAttempted: 5,
        passAccuracy: 80,
        passesReceived: 4,
        passDistance: 50,
        avgPassLength: 12.5,
        longPasses: 0,
        progressivePasses: 1,
        keyPasses: 1,
        dribbles: 1,
        dribblesUnderPressure: 0,
        carryDistance: 6.5,
        progressiveCarries: 0,
        tackles: 0,
        interceptions: 1,
        possessionsWon: 1,
        turnovers: 1,
        dispossessed: 0,
        shots: 1,
        shotsOnTarget: 0,
        goals: 0,
        assists: 1,
        passMap: [],
        passTargets: [],
        moments: [],
        rating: 7.6,
        ratingBreakdown: {
          base: 6.0,
          attacking: 1.15,
          passing: 0.52,
          dribbling: 0.24,
          defending: 0.34,
          activity: 0.25,
          discipline: -0.1,
        },
      },
      {
        key: "light-0-1",
        team: "light",
        rawKit: "light",
        marker: null,
        keeper: false,
        hud: null,
        tag: null,
        sampleTime: 21.0,
        sampleId: 1,
        position: "CM",
        seconds: 40.0,
        distance: 210.0,
        topSpeed: 28.5,
        sprints: 2,
        avgPos: [44, 30],
        points: [[44, 30]],
        touches: 3,
        possessionSeconds: 2.8,
        passesCompleted: 2,
        passesAttempted: 3,
        passAccuracy: 67,
        passesReceived: 2,
        passDistance: 24,
        avgPassLength: 12.0,
        longPasses: 0,
        progressivePasses: 0,
        keyPasses: 0,
        dribbles: 1,
        dribblesUnderPressure: 0,
        carryDistance: 5.0,
        progressiveCarries: 0,
        tackles: 1,
        interceptions: 0,
        possessionsWon: 1,
        turnovers: 1,
        dispossessed: 1,
        shots: 0,
        shotsOnTarget: 0,
        goals: 0,
        assists: 0,
        passMap: [],
        passTargets: [],
        moments: [],
        rating: 6.4,
        ratingBreakdown: {
          base: 6.0,
          attacking: 0,
          passing: 0.2,
          dribbling: 0.24,
          defending: 0.42,
          activity: 0.18,
          discipline: -0.24,
        },
      },
    ],
  };
  let match = {
    ...m,
    playerNames: { "dark-purple": "Reo017_" },
    playerStats,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, opts) => ({
      ok: true,
      json: async () => {
        if (path.endsWith("/player")) {
          const { key, name } = JSON.parse(opts.body);
          match = {
            ...match,
            playerNames: { ...match.playerNames, [key]: name },
          };
          return match;
        }
        return [match];
      },
    })),
  );
  const { container } = render(<App />);
  fireEvent.click(await screen.findByText("Review"));
  fireEvent.click(screen.getByRole("button", { name: /Performance & ratings/ }));
  // Defaults to marked club team (Black team) showing both dark players
  expect((await screen.findAllByText("8.9")).length).toBeGreaterThanOrEqual(2);
  expect(screen.getAllByText("Reo017_").length).toBeGreaterThan(0);
  expect(screen.queryByText(/Track 1 · 01:00/)).toBeNull();
  // Switch to All players -> opponent white team appears
  fireEvent.click(screen.getByRole("button", { name: "All players" }));
  expect(screen.getByText(/Track 1 · 01:00/)).toBeTruthy();
  // Switch stat category tab to Passing and toggle Pass map
  fireEvent.click(screen.getByRole("tab", { name: "Passing" }));
  expect(screen.getByText("ACC%")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Pass map" }));
  expect(screen.getByLabelText("Player pass and zone map")).toBeTruthy();
  // Rename player inline from Performance inspector
  fireEvent.click(screen.getByTitle("Rename Reo017_"));
  fireEvent.change(screen.getByLabelText("Edit player name"), {
    target: { value: "Captain Reo" },
  });
  fireEvent.click(screen.getByLabelText("Save name"));
  await screen.findAllByText("Captain Reo");
  // Clicking a moment jumps back to video player at moment time - 1s
  fireEvent.click(screen.getByText(/Completed pass to SINGH #10/));
  expect(container.querySelector("video").currentTime).toBeCloseTo(4.1, 1);
});

it("triggers player performance stats generation on a match without saved stats", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, opts) => ({
      ok: true,
      json: async () => {
        if (path.endsWith("/stats") && opts?.method === "POST")
          return { id: "job-stats-1", stage: "Tracking players" };
        if (path.endsWith("/jobs/job-stats-1"))
          return { id: "job-stats-1", stage: "Computing ratings", progress: 0.9, done: false };
        return [m];
      },
    })),
  );
  render(<App />);
  fireEvent.click(await screen.findByText("Review"));
  fireEvent.click(screen.getByRole("button", { name: /Performance & ratings/ }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: /Generate player stats & ratings/,
    }),
  );
  await screen.findByText("Computing ratings");
  expect(screen.getByText("90% complete")).toBeTruthy();
});

it("offers Full player stats & ratings mode on YouTube import", async () => {
  render(<App />);
  await screen.findByText("Review");
  fireEvent.change(screen.getByLabelText("Video URL"), {
    target: { value: "https://youtu.be/ABCDEFGHIJK" },
  });
  fireEvent.change(screen.getByLabelText("Analysis method"), {
    target: { value: "performance" },
  });
  fetch.mockResolvedValueOnce({
    ok: false,
    json: async () => ({ error: "Checked performance mode" }),
  });
  fireEvent.click(screen.getByText("Analyse full video"));
  await screen.findByText("Checked performance mode");
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
    url: "https://youtu.be/ABCDEFGHIJK",
    start: 0,
    end: null,
    mode: "performance",
  });
});
