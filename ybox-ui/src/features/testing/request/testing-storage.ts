import { createSectionStore } from "@/services/section-store";

export type TestingSection = "cases" | "reports" | "benchmarks" | "saved_requests" | "request_history" | "environments" | "cookies";

export const testingStorageKeys: Record<TestingSection, string> = {
  cases: "ybox.testing.cases.v1",
  reports: "ybox.testing.case-reports.v1",
  benchmarks: "ybox.testing.localBenchmarks.v1",
  saved_requests: "ybox.testing.saved-requests.v1",
  request_history: "ybox.testing.request-history.v1",
  environments: "ybox.testing.environments.v1",
  cookies: "ybox.testing.cookies.v1",
};

const store = createSectionStore<TestingSection>({
  keys: testingStorageKeys,
  getCommand: "get_testing_data",
  saveCommand: "save_testing_section",
});

export const readTestingSection = store.read;
export const writeTestingSection = store.write;
export const hydrateTestingStorage = store.hydrate;
export const resetTestingStorageForTests = store.resetForTests;
