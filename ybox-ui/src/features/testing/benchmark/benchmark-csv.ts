export interface BenchmarkCsvSample {
  elapsedMs: number;
  latencyMs: number;
  status: number | null;
  error: string | null;
}

function escapeCsv(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function benchmarkCsv(samples: readonly BenchmarkCsvSample[]): string {
  const rows = [["序号", "相对时间(ms)", "延迟(ms)", "状态码", "错误"]];
  samples.forEach((sample, index) => {
    rows.push([
      String(index + 1),
      sample.elapsedMs.toFixed(2),
      sample.latencyMs.toFixed(2),
      sample.status === null ? "" : String(sample.status),
      sample.error ?? "",
    ]);
  });
  return `\uFEFF${rows.map((row) => row.map(escapeCsv).join(",")).join("\r\n")}`;
}
