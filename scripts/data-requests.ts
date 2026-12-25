// Lists and answers the customers/data_request webhooks received by the app.
// The procedure is in docs/development.md.
import { recordAudit } from "../app/db/audit-log.server.ts";
import {
  completeDataRequest,
  getDataRequestAnswer,
  getDataRequests,
  requestLimitMs,
} from "../app/db/data-requests.server.ts";
import { eraseExpiredData } from "../app/db/retention.server.ts";

const [command, shop, requestId] = process.argv.slice(2);

function fail(message: string) {
  console.error(message);
  process.exitCode = 1;
}

// Also covers the time in which the server was stopped.
eraseExpiredData();

function record(shop: string, action: "disclose" | "complete") {
  recordAudit({ shop, actor: "operator", action, dataType: "data_request" });
}

if (command === "list") {
  // No personal data here: only which request to handle and by when.
  console.table(
    getDataRequests().map((request) => ({
      shop: request.shop,
      requestId: request.requestId,
      status: request.completedAt
        ? "completed"
        : request.erasedAt
          ? "erased without answer"
          : request.receivedAt.getTime() + requestLimitMs < Date.now()
            ? "open (overdue)"
            : "open",
      receivedAt: request.receivedAt.toISOString(),
      answerBy: new Date(
        request.receivedAt.getTime() + requestLimitMs,
      ).toISOString(),
      eraseBy: request.eraseBy?.toISOString() ?? "",
      closedAt: (request.completedAt ?? request.erasedAt)?.toISOString() ?? "",
    })),
  );
} else if (command === "show" && shop && requestId) {
  const answer = getDataRequestAnswer(shop, requestId);
  if (answer) {
    // Before the data is shown, so that none is shown without a record.
    record(shop, "disclose");
    console.log(JSON.stringify(answer, null, 2));
  } else fail("The request was not found.");
} else if (command === "complete" && shop && requestId) {
  if (completeDataRequest(shop, requestId)) {
    record(shop, "complete");
    console.log("Completed.");
  } else fail("No open request was found.");
} else {
  fail(
    "Usage: npm run data-requests -- list | show <shop> <requestId> | complete <shop> <requestId>",
  );
}
