import { fakerJA } from "@faker-js/faker";

export function makeTestCustomer(runId: string, position: number) {
  return {
    firstName: fakerJA.person.firstName(),
    lastName: fakerJA.person.lastName(),
    email: `tdjp-${runId}-${position}@example.com`,
    tags: ["testdata-jp", `testdata-jp-${runId}-${position}`],
  };
}

// The postal code matches the district. The street line has no street number.
export const testCustomerAddress = {
  countryCode: "JP",
  province: "東京都",
  city: "新宿区",
  zip: "160-0023",
  address1: "西新宿（テスト用・配送不可）",
};
