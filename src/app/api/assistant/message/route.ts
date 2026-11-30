/**
 * POST /api/assistant/message
 *
 * The single entry point for the assistant.
 *
 * Body:
 *   { text: "Ali bought 20 cartons of rice, paid 15000" }
 *   { audio: { base64, mimeType } }        ← fallback when the browser has no
 *                                            speech recognition
 *
 * Response: { ok: true, data: AssistantReply }
 *   kind: "answer" | "plan" | "clarify" | "error"
 *
 * A `kind: "error"` reply is still HTTP 200: the client keeps the user's words
 * and offers a retry. Only genuine server faults produce a 4xx/5xx.
 *
 * Security:
 *   - userId comes from the session cookie, never the body.
 *   - the AI never receives IDs or balances and never writes to the database.
 */

import { NextRequest } from "next/server";
import { requireAiAccess } from "@/lib/auth/get-current-user";
import { ok, fail, parseJsonBody } from "@/lib/utils/api";
import { BadRequestError } from "@/lib/errors";
import { handleMessage, toPublicReply } from "@/lib/assistant/service";
import { checkExecuteLimit } from "@/lib/smart-entry/rate-limit";
import type { AssistantError } from "@/lib/assistant/types";
import type { SpeechLanguage } from "@/lib/assistant/language";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_CHARS = 500;

const SPEECH_LANGUAGES: SpeechLanguage[] = ["en", "ur", "ps", "roman-ur", "mixed"];

type Body = {
  text?: unknown;
  audio?: { base64?: unknown; mimeType?: unknown };
  language?: unknown;
};

export async function POST(req: NextRequest) {
  try {
    const userId = await requireAiAccess(req);

    const limit = checkExecuteLimit(userId);
    if (!limit.allowed) {
      throw new BadRequestError(
        `Too many assistant requests. Try again in ${limit.retryAfterSec}s.`,
      );
    }

    const { data: body } = await parseJsonBody<Body>(req);
    if (!body) throw new BadRequestError("A request body is required.");

    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (text.length > MAX_TEXT_CHARS) {
      throw new BadRequestError(`Command is too long (max ${MAX_TEXT_CHARS} characters).`);
    }

    let audio: { base64: string; mimeType: string } | undefined;
    if (body.audio && typeof body.audio.base64 === "string" && body.audio.base64.length > 0) {
      const mimeType =
        typeof body.audio.mimeType === "string" && body.audio.mimeType
          ? body.audio.mimeType
          : "audio/webm";
      // base64 is ~4/3 of the byte size.
      if (body.audio.base64.length * 0.75 > MAX_AUDIO_BYTES) {
        throw new BadRequestError("Recording is too large (max 5 MB).");
      }
      audio = { base64: body.audio.base64, mimeType };
    }

    if (!text && !audio) {
      throw new BadRequestError("Say or type a command.");
    }

    // A silent clip makes the model invent a sale. The phone sends roughly
    // 8 KB per second of speech at 16 kHz; a clip under 3 KB cannot hold a
    // command, so it gets an honest "I didn't hear anything" instead of a
    // hallucinated plan.
    if (audio && audio.base64.length * 0.75 < 3_000) {
      const reply: AssistantError = {
        kind: "error",
        code: "INVALID_INPUT",
        text: "I didn't hear anything. Please try again.",
        preservedText: "",
        requestsUsed: 0,
        timings: { totalMs: 0 },
      };
      return ok(toPublicReply(reply));
    }

    const language =
      typeof body.language === "string" &&
      SPEECH_LANGUAGES.includes(body.language as SpeechLanguage)
        ? (body.language as SpeechLanguage)
        : undefined;

    const reply = await handleMessage(userId, { text, audio, language });
    return ok(toPublicReply(reply));
  } catch (error) {
    return fail(error);
  }
}
