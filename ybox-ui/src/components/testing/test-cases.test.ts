import { expect, it } from "vitest";
import { newDraft } from "./http-client";
import { snapshotCaseDraft } from "./test-cases";

it("drops disabled headers whose names resolve to credentials", () => {
  const draft = newDraft();
  draft.url = "https://example.org/";
  draft.headers = [{ id: "h", name: "{{header}}", value: "private", enabled: false }];
  expect(snapshotCaseDraft(draft, { header: "Authorization" }).headers).toEqual([]);
});
