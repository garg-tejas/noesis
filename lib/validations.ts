import { z } from "zod"
import { MAX_COMPARISON_ENTRIES } from "./contradiction-candidates"

// Source type enum
export const sourceTypeSchema = z.enum(["twitter", "blog", "youtube", "substack", "other"])
export const sourceFilterSchema = z.union([sourceTypeSchema, z.literal("all")])

const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"])

/** The URL is handed to the model provider to fetch, so only YouTube itself is accepted. */
export function isYouTubeUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === "https:" && !url.port && YOUTUBE_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}

// Distill API request schema
export const distillRequestSchema = z
  .object({
    rawText: z.string().max(200000, "Text too long (max 200,000 characters)").optional(),
    sourceType: sourceTypeSchema,
    youtubeUrl: z.string().max(2000).refine(isYouTubeUrl, "Enter a youtube.com or youtu.be link").optional(),
  })
  .refine(
    (data) => {
      // For YouTube, either youtubeUrl or rawText must be provided
      if (data.sourceType === "youtube") {
        return !!(data.youtubeUrl || data.rawText)
      }
      // For other sources, rawText is required
      return !!data.rawText
    },
    {
      message: "rawText is required for non-YouTube sources, or provide youtubeUrl for YouTube",
    }
  )

// Distilled content schema (for validation of AI response)
const MAX_ITEM_LENGTH = 5000
const textList = (maxItems: number) => z.array(z.string().max(MAX_ITEM_LENGTH))
  .transform((items) => items.map((item) => item.trim()).filter(Boolean).slice(0, maxItems))

export const distilledContentSchema = z.object({
  core_ideas: textList(50),
  context: z.string().max(10000),
  actionables: textList(50),
  tags: textList(30).transform((tags) => [...new Map(tags.map((tag) => [tag.toLowerCase(), tag])).values()]),
  quality_score: z.number().min(0).max(100),
})

// Contradiction model response. Quotes stay unknown here; lib/contradiction-evidence.ts checks them.
export const contradictionResponseSchema = z.object({
  contradictions: z.array(z.object({
    item1_id: z.string(),
    item2_id: z.string(),
    description: z.string().trim().min(1).transform((value) => value.slice(0, 1000)),
    source_1_quote: z.unknown().optional(),
    source_2_quote: z.unknown().optional(),
  })),
})

// Create-entry API request schema
export const createEntrySchema = z.object({
  sourceType: sourceTypeSchema,
  originalUrl: z.string().trim().max(2000)
    .refine((value) => value === "" || /^https?:\/\//i.test(value), "Only http and https links can be saved")
    .default(""),
  author: z.string().trim().max(300).transform((value) => value || "Unknown"),
  rawText: z.string().max(200000, "Text too long (max 200,000 characters)").optional(),
  distilled: distilledContentSchema,
})

export const scrapeSubstackSchema = z.object({ url: z.string().trim().min(1, "url is required").max(2000) })

/** Accepts every topic that can be stored, so each topic the library offers can be selected. */
const tagFilterSchema = z.array(z.string().trim().max(MAX_ITEM_LENGTH)).max(50).default([])

export const semanticSearchQuerySchema = z.object({
  q: z.string().trim().min(2, "Enter at least 2 characters").max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  sourceFilter: sourceFilterSchema.default("all"),
  minQualityScore: z.coerce.number().min(0).max(100).default(0),
  selectedTags: tagFilterSchema,
})

export const tensionVerdictSchema = z.enum(["open", "confirmed", "compatible", "dismissed"])
export const tensionUpdateSchema = z.object({ verdict: tensionVerdictSchema })
export const uuidParamSchema = z.string().uuid()
/** Out-of-range or malformed limits fall back instead of failing a read-only list. */
export const recentLimitSchema = z.coerce.number().int().catch(6).transform((value) => Math.min(Math.max(value, 1), 20))

// Contradictions API request schema
export const contradictionsRequestSchema = z.object({
  entryIds: z
    .array(z.string().uuid("Invalid entry ID"))
    .min(2, "At least 2 entries required for contradiction detection")
    .max(MAX_COMPARISON_ENTRIES, `Too many entries (max ${MAX_COMPARISON_ENTRIES})`)
    .refine((entryIds) => new Set(entryIds).size === entryIds.length, {
      message: "Duplicate entry IDs are not allowed",
    }),
})

export const entriesSearchQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  searchQuery: z.string().trim().max(200).default(""),
  minQualityScore: z.coerce.number().min(0).max(100).default(0),
  sourceFilter: sourceFilterSchema.default("all"),
  showLowQuality: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  selectedTags: tagFilterSchema,
})

/** Each topic is its own `tag` parameter, because a topic may itself contain a comma. */
export const readTagParams = (params: URLSearchParams) => params.getAll("tag").filter((tag) => tag.trim())

/** Query parameters shared by `GET /api/entries` and `GET /api/dashboard`. */
export const parseEntriesQuery = (params: URLSearchParams) =>
  entriesSearchQuerySchema.safeParse({ ...Object.fromEntries(params), selectedTags: readTagParams(params) })

export const substackIntegrationSchema = z.object({
  sessionCookie: z
    .string()
    .trim()
    .min(20, "Paste the full Substack Cookie header")
    .max(12000, "Cookie header is unexpectedly long")
    .refine((value) => !/[\r\n]/.test(value), "Cookie header must be a single line"),
  syncLikes: z.boolean().default(true),
  syncSaves: z.boolean().default(true),
})

// Type exports
export type DistillRequest = z.infer<typeof distillRequestSchema>
export type ContradictionsRequest = z.infer<typeof contradictionsRequestSchema>
export type EntriesSearchQuery = z.infer<typeof entriesSearchQuerySchema>
export type SubstackIntegrationInput = z.infer<typeof substackIntegrationSchema>
