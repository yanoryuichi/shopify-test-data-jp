import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

import { read } from "./order-write.server";
import { writeShopifyResource } from "./resource-write.server";

const uploadTimeoutMs = 30_000;

const productAccessQuery = `#graphql
  query ProductGenerationAccess {
    currentAppInstallation { accessScopes { handle } }
    shop { currencyCode }
  }
`;
const productAccessResponse = v.object({
  data: v.object({
    currentAppInstallation: v.object({
      accessScopes: v.array(v.object({ handle: v.string() })),
    }),
    shop: v.object({ currencyCode: v.string() }),
  }),
});

/** The store currency, or nothing when the app cannot write products. */
export async function getProductGenerationCurrency(admin: AdminApiContext) {
  const { data } = await read(admin, productAccessQuery, productAccessResponse);
  const scopes = new Set(
    data.currentAppInstallation.accessScopes.map(({ handle }) => handle),
  );
  return scopes.has("write_products") ? data.shop.currencyCode : undefined;
}

const stagedUploadMutation = `#graphql
  mutation StageProductImage($input: [StagedUploadInput!]!) {
    stagedUploadsCreate(input: $input) {
      stagedTargets { url resourceUrl parameters { name value } }
      userErrors { field message }
    }
  }
`;
const stagedUploadResponse = v.object({
  data: v.object({
    stagedUploadsCreate: v.object({
      stagedTargets: v.array(
        v.object({
          url: v.nullable(v.pipe(v.string(), v.url())),
          resourceUrl: v.nullable(v.pipe(v.string(), v.url())),
          parameters: v.array(
            v.object({ name: v.string(), value: v.string() }),
          ),
        }),
      ),
      userErrors: v.array(v.unknown()),
    }),
  }),
});

/**
 * Sends the PNG to a staged upload target and returns the URL to give the
 * product, or nothing when the job stopped before the upload. Nothing is
 * created in the store until the product refers to it, so a failure here can
 * be retried.
 */
export async function uploadProductImage(
  admin: AdminApiContext,
  png: Buffer,
  filename: string,
  isActive: () => boolean,
) {
  const { data } = await read(
    admin,
    stagedUploadMutation,
    stagedUploadResponse,
    {
      input: [
        {
          filename,
          mimeType: "image/png",
          resource: "IMAGE",
          httpMethod: "POST",
          fileSize: String(png.length),
        },
      ],
    },
  );
  const [target] = data.stagedUploadsCreate.stagedTargets;
  if (!target?.url || !target.resourceUrl) {
    throw new Error("Shopify returned no staged upload target");
  }
  // A job stopped meanwhile sends nothing more.
  if (!isActive()) return;

  const form = new FormData();
  for (const { name, value } of target.parameters) form.append(name, value);
  form.append(
    "file",
    new Blob([new Uint8Array(png)], { type: "image/png" }),
    filename,
  );
  const response = await fetch(target.url, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(uploadTimeoutMs),
  });
  if (!response.ok) throw new Error("The product image upload failed");
  return target.resourceUrl;
}

const createProductMutation = `#graphql
  mutation CreateTestProduct($input: ProductSetInput!) {
    productSet(synchronous: true, input: $input) {
      product { id }
      userErrors { field message code }
    }
  }
`;

export const productDescription =
  "<p>TestData JPで作成したテスト商品です。</p>";

/**
 * Creates an active product with its default variant only, untracked
 * inventory and the image. It is not published to any sales channel.
 */
export function createTestProduct(
  admin: AdminApiContext,
  {
    title,
    price,
    tag,
    imageUrl,
    filename,
  }: {
    title: string;
    price: string;
    tag: string;
    imageUrl: string;
    filename: string;
  },
) {
  const option = { name: "Title", values: [{ name: "Default Title" }] };
  return writeShopifyResource(
    admin,
    createProductMutation,
    {
      input: {
        title,
        descriptionHtml: productDescription,
        status: "ACTIVE",
        tags: ["testdata-jp", tag],
        productOptions: [option],
        files: [
          {
            originalSource: imageUrl,
            contentType: "IMAGE",
            alt: title,
            filename,
          },
        ],
        variants: [
          {
            optionValues: [{ optionName: "Title", name: "Default Title" }],
            price,
            inventoryItem: { tracked: false, requiresShipping: true },
          },
        ],
      },
    },
    "productSet",
    "product",
  );
}

const rejectionSchema = v.object({
  // Error codes are enum values; anything else is dropped.
  code: v.nullish(v.pipe(v.string(), v.regex(/^[A-Z][A-Z_]{0,63}$/))),
  field: v.nullish(v.array(v.string())),
});
const productFieldNames = new Set([
  "input",
  "title",
  "descriptionHtml",
  "status",
  "tags",
  "productOptions",
  "files",
  "originalSource",
  "variants",
  "optionValues",
  "price",
  "inventoryItem",
]);

/** A code and field path without the values that were sent. */
export function getProductRejection(errors: unknown[]) {
  for (const error of errors) {
    const parsed = v.safeParse(rejectionSchema, error);
    if (!parsed.success) continue;
    const { code, field } = parsed.output;
    const safeField = field
      ?.filter((part) => productFieldNames.has(part) || /^\d{1,3}$/.test(part))
      .join(".");
    if (code || safeField)
      return { code: code ?? null, field: safeField || null };
  }
  return null;
}

const reconciliationQuery = `#graphql
  query FindTestProduct($query: String!) {
    products(first: 2, query: $query) { nodes { id tags } }
  }
`;
const reconciliationResponse = v.object({
  data: v.object({
    products: v.object({
      nodes: v.array(v.object({ id: v.string(), tags: v.array(v.string()) })),
    }),
  }),
});

/** The one product with the run's tag, or nothing when it is not unique. */
export async function findTestProduct(admin: AdminApiContext, tag: string) {
  const { data } = await read(
    admin,
    reconciliationQuery,
    reconciliationResponse,
    {
      query: `tag:"${tag}"`,
    },
  );
  const { nodes } = data.products;
  if (nodes.length !== 1) return;
  const [product] = nodes;
  if (product.tags.includes("testdata-jp") && product.tags.includes(tag)) {
    return product.id;
  }
}

const mediaStatusQuery = `#graphql
  query TestProductMedia($id: ID!) {
    product(id: $id) { media(first: 1) { nodes { status } } }
  }
`;
const mediaStatusResponse = v.object({
  data: v.object({
    product: v.nullable(
      v.object({
        media: v.object({ nodes: v.array(v.object({ status: v.string() })) }),
      }),
    ),
  }),
});

/**
 * "no_media" while the product has no image yet, which Shopify may still be
 * attaching, and "missing_product" when the product itself is gone.
 */
export async function getProductMediaStatus(
  admin: AdminApiContext,
  productId: string,
) {
  const { data } = await read(admin, mediaStatusQuery, mediaStatusResponse, {
    id: productId,
  });
  if (!data.product) return "missing_product";
  const status = data.product.media.nodes[0]?.status;
  if (status === "READY" || status === "FAILED") return status;
  return status ? "PROCESSING" : "no_media";
}
