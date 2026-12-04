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
