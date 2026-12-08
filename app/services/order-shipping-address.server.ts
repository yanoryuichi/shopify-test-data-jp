import { fakerJA } from "@faker-js/faker";

// Postal codes with their own prefecture, city and town. No street number is
// given and the line says that nothing can be delivered there.
const testAreas = [
  {
    zip: "060-0001",
    provinceCode: "JP-01",
    city: "札幌市中央区",
    town: "北一条西",
  },
  {
    zip: "980-0021",
    provinceCode: "JP-04",
    city: "仙台市青葉区",
    town: "中央",
  },
  { zip: "100-0005", provinceCode: "JP-13", city: "千代田区", town: "丸の内" },
  { zip: "160-0023", provinceCode: "JP-13", city: "新宿区", town: "西新宿" },
  {
    zip: "220-0012",
    provinceCode: "JP-14",
    city: "横浜市西区",
    town: "みなとみらい",
  },
  { zip: "460-0008", provinceCode: "JP-23", city: "名古屋市中区", town: "栄" },
  { zip: "530-0001", provinceCode: "JP-27", city: "大阪市北区", town: "梅田" },
  { zip: "730-0011", provinceCode: "JP-34", city: "広島市中区", town: "基町" },
  {
    zip: "810-0001",
    provinceCode: "JP-40",
    city: "福岡市中央区",
    town: "天神",
  },
  { zip: "900-0015", provinceCode: "JP-47", city: "那覇市", town: "久茂地" },
] as const;

export type ShippingAddressInput = {
  firstName: string | null;
  lastName: string | null;
  address1: string | null;
  address2?: string | null;
  city: string | null;
  provinceCode: string | null;
  zip: string | null;
  countryCode: string;
};

export function makeTestShippingAddress(): ShippingAddressInput {
  const { zip, provinceCode, city, town } =
    fakerJA.helpers.arrayElement(testAreas);
  return {
    firstName: fakerJA.person.firstName(),
    lastName: fakerJA.person.lastName(),
    address1: `${town}（テスト用・配送不可）`,
    city,
    provinceCode,
    zip,
    countryCode: "JP",
  };
}
