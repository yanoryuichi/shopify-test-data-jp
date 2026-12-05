import * as v from "valibot";

export const maxCustomerCount = 10;

export const customerCountSchema = v.pipe(
  v.string(),
  v.trim(),
  v.regex(/^[0-9]+$/),
  v.transform(Number),
  v.safeInteger(),
  v.minValue(1),
  v.maxValue(maxCustomerCount),
);

export const customerRunIdSchema = v.pipe(v.string(), v.uuid());

export const aliasEmailDomains = [
  "gmail.com",
  "outlook.com",
  "outlook.jp",
  "hotmail.com",
  "hotmail.co.jp",
  "live.jp",
  "live.com",
  "msn.com",
];

// The alias suffix adds up to 16 characters to the 64-character local part.
const maxBaseLocalLength = 48;

export const customerBaseEmailSchema = v.pipe(
  v.string(),
  v.trim(),
  v.toLowerCase(),
  v.regex(/^[a-z0-9_-]+(\.[a-z0-9_-]+)*@[a-z.]+$/),
  v.check((email) => {
    const [local, domain] = email.split("@");
    return (
      local.length <= maxBaseLocalLength && aliasEmailDomains.includes(domain)
    );
  }),
);

export const customerEmailSourceSchema = v.picklist(["example", "alias"]);

export const baseEmailMessage = `対応ドメイン（${aliasEmailDomains.join("、")}）のメールアドレスを、「+」を含めず、@より前を${maxBaseLocalLength}文字以内で入力してください。`;

export function customerRunEmail(
  runId: string,
  position: number,
  baseEmail?: string | null,
) {
  if (!baseEmail) return `tdjp-${runId}-${position}@example.com`;
  const [local, domain] = baseEmail.split("@");
  const token = runId.replaceAll("-", "").slice(0, 8).toLowerCase();
  return `${local}+tdjp${token}-${position}@${domain}`;
}
