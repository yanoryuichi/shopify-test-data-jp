import type { ActionFunctionArgs } from "react-router";
import { updateSessionScope } from "../db/sessions.server";
import { processDeliveryOnce } from "../db/webhook-deliveries.server";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { payload, session, topic, shop, webhookId } =
    await authenticate.webhook(request);
  console.log(`Received ${topic} webhook`);

  const current: unknown = payload.current;
  if (session) {
    if (
      !Array.isArray(current) ||
      !current.every((scope) => typeof scope === "string")
    ) {
      return new Response(null, { status: 400 });
    }

    processDeliveryOnce(webhookId, () =>
      updateSessionScope(shop, session.id, current.join(",")),
    );
  }

  return new Response();
};
