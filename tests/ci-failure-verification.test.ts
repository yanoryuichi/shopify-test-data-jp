import { expect, test } from "vitest";

test("temporary CI failure verification for issue #9", () => {
  expect("intentional failure").toBe("success");
});
