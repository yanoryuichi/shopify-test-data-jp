import { fakerJA } from "@faker-js/faker";
import { expect, test } from "vitest";

test("reproduces Japanese fixture data from the same seed", () => {
  fakerJA.seed(42);
  const fullName = fakerJA.person.fullName();
  const prefecture = fakerJA.location.state();

  expect(fullName).toMatch(/\p{Script=Han}/u);
  expect(prefecture).toMatch(/[都道府県]$/u);

  fakerJA.seed(42);
  expect(fakerJA.person.fullName()).toBe(fullName);
  expect(fakerJA.location.state()).toBe(prefecture);
});
