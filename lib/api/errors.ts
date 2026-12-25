import { NextResponse } from "next/server"
import type { AIServiceError } from "@/services/geminiService"
import type { ApiErrorCode, ApiErrorResponse } from "@/types"

export const errorResponse = (
  status: number,
  code: ApiErrorCode,
  error: string,
  details?: unknown,
  headers?: Record<string, string>
) => NextResponse.json({ error, code, details } satisfies ApiErrorResponse, { status, headers })

export const aiErrorResponse = (error: AIServiceError) => error.code === "UPSTREAM_TIMEOUT"
  ? errorResponse(504, error.code, "AI processing timed out. Please try again.")
  : errorResponse(503, error.code, "AI service is temporarily unavailable. Please try again.")
