import {
  handlePropertyLeadBriefPost,
} from "../../../../lib/aileadz/composites";
import {
  create402ChallengeResponse,
  withX402Payment,
} from "../../../../lib/x402/protocol";

export const dynamic = "force-dynamic";

export function GET(req: Request): Response {
  return create402ChallengeResponse(req, "property-lead-brief");
}

export const POST = withX402Payment("property-lead-brief", handlePropertyLeadBriefPost);
