// Lists and answers the customers/data_request webhooks received by the app.
// The procedure is in docs/development.md.
import {
  completeDataRequest,
  eraseExpiredDataRequests,
  getDataRequestAnswer,
  getDataRequests,
  requestLimitMs,
} from "../app/db/data-requests.server.ts";

const [command, shop, requestId] = process.argv.slice(2);

function fail(message: string) {
  console.error(message);
  process.exitCode = 1;
}

if (command === "list") {
  eraseExpiredDataRequests();
  // No personal data here: only which request to handle and by when.
  console.table(
    getDataRequests().map((request) => ({
      shop: request.shop,
      requestId: request.requestId,
      status: request.completedAt
        ? "completed"
        : request.erasedAt
          ? "erased without answer"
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
  if (answer) console.log(JSON.stringify(answer, null, 2));
  else fail("The request was not found.");
} else if (command === "complete" && shop && requestId) {
  if (completeDataRequest(shop, requestId)) console.log("Completed.");
  else fail("No open request was found.");
} else {
  fail(
    "Usage: npm run data-requests -- list | show <shop> <requestId> | complete <shop> <requestId>",
  );
}
