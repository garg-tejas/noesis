import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { tensionUpdateSchema, uuidParamSchema } from "@/lib/validations"
import { setTensionVerdict } from "@/lib/server/tension-ledger"
import { errorResponse } from "@/lib/api/errors"
import { createRouteLogger } from "@/lib/api/server-log"

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const log = createRouteLogger("/api/contradictions/[id]")
  const supabaseClient = await createClient()
  const { data: { user }, error: authError } = await supabaseClient.auth.getUser()
  if (authError || !user) return errorResponse(401, "UNAUTHORIZED", "Authentication required")

  const id = uuidParamSchema.safeParse((await context.params).id)
  const body = tensionUpdateSchema.safeParse(await request.json().catch(() => null))
  if (!id.success || !body.success) return errorResponse(400, "VALIDATION_FAILED", "Invalid verdict")

  try {
    if (!await setTensionVerdict(supabaseClient, user.id, id.data, body.data.verdict)) {
      return errorResponse(404, "BAD_REQUEST", "Tension not found")
    }
    log.info("tension.reviewed", { userId: user.id, verdict: body.data.verdict })
    return NextResponse.json({ ok: true })
  } catch (error) {
    log.error("request.failed", error, { userId: user.id })
    return errorResponse(500, "INTERNAL_ERROR", "Failed to save the verdict")
  }
}
