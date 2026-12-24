"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { scheduleAbortableRequest } from "@/lib/request-lifecycle"
import { getTensionLedger, reviewTension } from "@/services/storageService"
import type { TensionLedger, TensionVerdict } from "@/types"

const VERDICTS: { value: TensionVerdict; label: string; hint: string }[] = [
  { value: "open", label: "Open", hint: "Not reviewed yet" },
  { value: "confirmed", label: "Real conflict", hint: "The sources disagree" },
  { value: "compatible", label: "Compatible", hint: "Both hold in their own context" },
  { value: "dismissed", label: "Not useful", hint: "Noise or a misreading" },
]

export default function TensionsPage() {
  const [ledger, setLedger] = useState<TensionLedger | null>(null)
  const [filter, setFilter] = useState<TensionVerdict>("open")
  const [error, setError] = useState<string | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)

  useEffect(() => scheduleAbortableRequest(getTensionLedger, {
    success: setLedger,
    error: () => setError("Could not load tracked tensions. Please try again."),
    settled: () => undefined,
  }), [])

  const review = useCallback(async (id: string, verdict: TensionVerdict) => {
    setSavingId(id)
    setError(null)
    try {
      await reviewTension(id, verdict)
      setLedger(await getTensionLedger())
    } catch {
      setError("Could not save that verdict. Please try again.")
    } finally {
      setSavingId(null)
    }
  }, [])

  const visible = ledger?.tensions.filter((tension) => tension.verdict === filter) ?? []

  return (
    <main className="max-w-5xl mx-auto px-6 py-12">
      <Link href="/dashboard" className="inline-flex items-center gap-2 text-sm text-muted-foreground"><ArrowLeft size={15} />Knowledge library</Link>
      <h1 className="text-4xl md:text-5xl mt-8">Tension ledger</h1>
      <p className="text-muted-foreground leading-7 mt-4 max-w-2xl">Every conflict found between your sources, with the passages behind it. Your verdict is final and a new scan never overwrites it.</p>
      {error ? <p role="alert" className="border border-red-200 bg-red-50 p-4 mt-6 text-sm text-red-800">{error}</p> : null}
      {!ledger ? (error ? null : <p role="status" className="desk-label text-muted-foreground mt-10">Loading...</p>) : <>
        <p className="text-sm mt-8" role="status">
          {ledger.precision === null
            ? "Review a tension to start measuring how often the detector is right."
            : `You confirmed ${Math.round(ledger.precision * 100)}% of the ${ledger.counts.confirmed + ledger.counts.compatible + ledger.counts.dismissed} tensions you reviewed.`}
        </p>
        <div role="group" aria-label="Filter by verdict" className="flex flex-wrap gap-2 mt-5 mb-8">
          {VERDICTS.map(({ value, label }) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)} className={`source-tag ${filter === value ? "!bg-primary !text-white" : ""}`}>{label} / {ledger.counts[value]}</button>)}
        </div>
        {visible.length === 0 ? <p className="border-y border-border py-12 text-muted-foreground">Nothing here.</p> : visible.map((tension) => (
          <article key={tension.id} className="border border-border bg-card rounded-sm p-6 mb-5">
            <p className="font-medium whitespace-pre-line">{tension.description}</p>
            <div className="grid md:grid-cols-2 gap-4 mt-5">
              {(["item1", "item2"] as const).map((side) => (
                <div key={side} className="border border-border bg-background rounded-sm p-4 text-sm">
                  <p className="desk-label text-primary mb-2">{tension[side].author}</p>
                  {tension.quotes
                    ? <blockquote className="whitespace-pre-wrap leading-6">{tension.quotes[side]}</blockquote>
                    : <p className="text-muted-foreground leading-6">{tension[side].coreIdea}</p>}
                </div>
              ))}
            </div>
            <div role="group" aria-label="Your verdict" className="flex flex-wrap gap-2 mt-5">
              {VERDICTS.filter(({ value }) => value !== tension.verdict).map(({ value, label, hint }) => (
                <button key={value} type="button" title={hint} disabled={savingId === tension.id} onClick={() => review(tension.id, value)} className="desk-link !py-2 !px-3 disabled:opacity-40">{value === "open" ? "Reopen" : label}</button>
              ))}
            </div>
          </article>
        ))}
      </>}
    </main>
  )
}
