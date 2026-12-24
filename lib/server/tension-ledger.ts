import type { SupabaseClient } from "@supabase/supabase-js"
import { fetchRecentContradictionsInsights } from "@/lib/server/dashboard-queries"
import type { TensionLedger, TensionVerdict } from "@/types"

const VERDICTS: TensionVerdict[] = ["open", "confirmed", "compatible", "dismissed"]

export async function fetchTensionLedger(client: SupabaseClient, userId: string): Promise<TensionLedger> {
  const [tensions, ...counts] = await Promise.all([
    fetchRecentContradictionsInsights(client, userId, 200),
    ...VERDICTS.map(async (verdict) => {
      const { count, error } = await client.from("contradictions")
        .select("id", { count: "exact", head: true }).eq("user_id", userId).eq("verdict", verdict)
      if (error) throw error
      return count ?? 0
    }),
  ])
  const byVerdict = Object.fromEntries(VERDICTS.map((verdict, index) => [verdict, counts[index]])) as Record<TensionVerdict, number>
  const reviewed = byVerdict.confirmed + byVerdict.compatible + byVerdict.dismissed
  return { tensions, counts: byVerdict, precision: reviewed ? byVerdict.confirmed / reviewed : null }
}

/** Returns false when the row does not exist or belongs to someone else. */
export async function setTensionVerdict(
  client: SupabaseClient, userId: string, id: string, verdict: TensionVerdict
): Promise<boolean> {
  const { data, error } = await client.from("contradictions")
    .update({ verdict, reviewed_at: verdict === "open" ? null : new Date().toISOString() })
    .eq("id", id).eq("user_id", userId).select("id")
  if (error) throw error
  return (data ?? []).length === 1
}
