import { beforeEach, describe, expect, it } from "vitest";
import {
  addSpeedReport,
  loadSpeedReports,
  saveSpeedReports,
  speedReportsToCsv,
  speedReportsToJson,
  type SpeedTestReport,
} from "./speed-test-history";

function report(id: string, overrides: Partial<SpeedTestReport> = {}): SpeedTestReport {
  return {
    id,
    finishedAt: 1_700_000_000_000,
    node: "domestic",
    lite: false,
    downloadMbps: 56.78,
    uploadMbps: 12.34,
    latencyMs: 23.45,
    jitterMs: 1.2,
    ...overrides,
  };
}

describe("speed-test-history", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("adds reports, keeps at most 20 entries and persists them", () => {
    let reports: SpeedTestReport[] = [];
    for (let index = 0; index < 25; index += 1) {
      reports = addSpeedReport(reports, report(`r${index}`, { finishedAt: 1_700_000_000_000 + index }));
    }
    expect(reports).toHaveLength(20);
    expect(reports[0].id).toBe("r24");
    saveSpeedReports(reports);
    expect(loadSpeedReports().map((item) => item.id)).toEqual(reports.map((item) => item.id));
  });

  it("ignores invalid stored data", () => {
    localStorage.setItem("ybox.speed-test-reports", "not-json");
    expect(loadSpeedReports()).toEqual([]);
    localStorage.setItem("ybox.speed-test-reports", JSON.stringify([{ id: "bad" }, report("ok")]));
    expect(loadSpeedReports().map((item) => item.id)).toEqual(["ok"]);
  });

  it("exports JSON and CSV reports", () => {
    const json = JSON.parse(speedReportsToJson([report("a")])) as { reports: SpeedTestReport[] };
    expect(json.reports[0].downloadMbps).toBe(56.78);
    const lines = speedReportsToCsv([report("a"), report("b", { node: "overseas", lite: true, latencyMs: 30 })]).split("\n");
    expect(lines[0]).toBe("finishedAt,node,mode,downloadMbps,uploadMbps,latencyMs,jitterMs,p95Ms,downloadPeakMbps,uploadPeakMbps,downloadBytes,uploadBytes,interfaceIndex,retried,rounds,family,streams,downloadLoadedMs,uploadLoadedMs,transport");
    expect(lines[1]).toBe("2023-11-14T22:13:20.000Z,domestic,standard,56.78,12.34,23.45,1.20,,,,,,,false,1,auto,auto,,,");
    expect(lines[2]).toContain(",overseas,lite,");
  });
});
