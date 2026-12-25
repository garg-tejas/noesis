import type { SupabaseClient } from "@supabase/supabase-js"
import { fetchRecentContradictionsInsights } from "@/lib/server/dashboard-queries"
import type { TensionLedger, TensionVerdict } from "@/types"

export async function fetchTensionLedger(client: SupabaseClient, userId: string): Promise<TensionLedger> {
  const tensions = await fetchRecentContradictionsInsights(client, userId)
  const counts: Record<TensionVerdict, number> = { open: 0, confirmed: 0, compatible: 0, dismissed: 0 }
  for (const { verdict } of tensions) counts[verdict]++
  const reviewed = tensions.length - counts.open
  return { tensions, counts, precision: reviewed ? counts.confirmed / reviewed : null }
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
