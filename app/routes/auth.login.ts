import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";

// The SDK reserves this path and answers it with an error when it reaches
// authenticate.admin() in auth.$.tsx. The index route handles the request instead.
export const loader = ({ request }: LoaderFunctionArgs) => {
  return redirect(`/${new URL(request.url).search}`);
};
