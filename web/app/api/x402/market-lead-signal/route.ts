import {
  handleMarketLeadSignalPost,
} from "../../../../lib/aileadz/composites";
import {
  create402ChallengeResponse,
  withX402Payment,
} from "../../../../lib/x402/protocol";

export const dynamic = "force-dynamic";

export function GET(req: Request): Response {
  return create402ChallengeResponse(req, "market-lead-signal");
}

export const POST = withX402Payment("market-lead-signal", handleMarketLeadSignalPost);
