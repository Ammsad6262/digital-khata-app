/**
 * GET /api/assistant/status
 *
 * Reports one user-facing fact: whether the free AI can still answer today, and
 * if not, roughly when it will. No model names, no counters, no provider detail.
 * Developer diagnostics live at `/api/admin/diagnostics`.
 */

import { NextRequest } from "next/server";
import { requireActiveAccess } from "@/lib/auth/get-current-user";
import { resolvePoolForUser } from "@/lib/ai/key-pool";
import { hasAiAccess } from "@/lib/services/entitlement";
import { ok, fail } from "@/lib/utils/api";
import { getAssistantStatus } from "@/lib/assistant/service";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export async function GET(req: NextRequest) {
  try {
    const userId = await requireActiveAccess(req);
    // OWNER/AFFILIATE report on the owner pool they actually spend from;
    // everyone else on the customer pool. Otherwise an owner would see "not
    // ready" (and the client would skip server AI) because a customer's daily
    // budget ran out.
    const pool = await resolvePoolForUser(userId);
    const [status, aiEnabled] = await Promise.all([
      getAssistantStatus(pool),
      hasAiAccess(userId),
    ]);
    return ok({ ready: status.ready, retryAt: status.retryAt, aiEnabled });
  } catch (error) {
    return fail(error);
  }
}
