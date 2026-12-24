import type { SupabaseClient } from "@supabase/supabase-js"
import { GoogleGenAI } from "@google/genai"
import { AIServiceError, runGeminiWithRetry } from "@/services/geminiService"
import type { DistilledContent } from "@/types"

/** Must match the vector(768) column in scripts/012_hybrid_search.sql. */
export const EMBEDDING_DIMENSIONS = 768
export const EMBEDDING_MODEL = process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001"
const INDEX_BATCH_SIZE = 20

type EmbeddableRow = { id: string; author: string; raw_text: string | null; distilled: DistilledContent }

export function embeddingText(row: Pick<EmbeddableRow, "author" | "raw_text" | "distilled">): string {
  const { core_ideas, context, tags, actionables } = row.distilled
  return [core_ideas.join("\n"), context, actionables.join("\n"), `Topics: ${tags.join(", ")}`, (row.raw_text ?? "").slice(0, 2000)]
    .filter(Boolean).join("\n\n")
}

export async function embedTexts(
  texts: string[],
  taskType: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY",
  apiKey: string,
  maxRetries?: number
): Promise<number[][]> {
  const ai = new GoogleGenAI({ apiKey })
  return runGeminiWithRetry("embedTexts", async (abortSignal) => {
    const response = await ai.models.embedContent({
      model: EMBEDDING_MODEL,
      contents: texts,
      config: { taskType, outputDimensionality: EMBEDDING_DIMENSIONS, abortSignal },
    })
    const vectors = (response.embeddings ?? []).map((embedding) => embedding.values ?? [])
    // Some models fold several inputs into one vector. Storing that against every row would be silent corruption.
    if (vectors.length !== texts.length || vectors.some((vector) => vector.length !== EMBEDDING_DIMENSIONS)) {
      throw new AIServiceError("UPSTREAM_ERROR", "embedTexts returned an unexpected shape")
    }
    return vectors
  }, { maxRetries })
}

/**
 * Embeds the user's entries that have no vector for the current model. Runs after a
 * save, a sync or a search, so old libraries fill in without a separate backfill job
 * and changing GEMINI_EMBEDDING_MODEL re-indexes instead of mixing vector spaces.
 */
export async function indexMissingEntries(client: SupabaseClient, userId: string, apiKey: string): Promise<number> {
  const { data, error } = await client
    .from("knowledge_entries")
    .select("id, author, raw_text, distilled")
    .eq("user_id", userId)
    .or(`embedding_model.is.null,embedding_model.neq."${EMBEDDING_MODEL}"`)
    .order("created_at", { ascending: false })
    .limit(INDEX_BATCH_SIZE)
  if (error) throw error
  const rows = (data ?? []) as EmbeddableRow[]
  if (!rows.length) return 0

  const vectors = await embedTexts(rows.map(embeddingText), "RETRIEVAL_DOCUMENT", apiKey, 0)
  for (const [index, row] of rows.entries()) {
    const { error: updateError } = await client
      .from("knowledge_entries")
      .update({ embedding: JSON.stringify(vectors[index]), embedding_model: EMBEDDING_MODEL })
      .eq("id", row.id)
      .eq("user_id", userId)
    if (updateError) throw updateError
  }
  return rows.length
}
