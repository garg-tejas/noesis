"use client"

import type React from "react"
import { SourceComparisonEvidence } from "@/components/SourceComparisonEvidence"
import Link from "next/link"
import { useEffect, useMemo, useRef, useState } from "react"
import { X, Loader2, GitCompareArrows, AlertTriangle } from "lucide-react"
import type { KnowledgeEntry, Contradiction, ContradictionCoverage } from "../types"
import { ApiClientError, toApiClientError, toUserFacingErrorMessage } from "@/lib/api/client-errors"
import { useRouter } from "next/navigation"
import { MAX_COMPARISON_ENTRIES } from "@/lib/contradiction-candidates"
import { contradictionRequestKey, scheduleAbortableRequest } from "@/lib/request-lifecycle"
import type { ContradictionReview } from "@/lib/contradiction-evidence"

interface ContradictionModalProps {
  isOpen: boolean
  onClose: () => void
  entries: KnowledgeEntry[]
  onAnalyzed?: () => void
}

const ContradictionDialog: React.FC<ContradictionModalProps> = ({ isOpen, onClose, entries: allEntries, onAnalyzed }) => {
  // The library arrives newest first, so the cap keeps the most recent sources.
  const entries = useMemo(() => allEntries.slice(0, MAX_COMPARISON_ENTRIES), [allEntries])
  const router = useRouter()
  const canCompare = new Set(entries.map((entry) => entry.id)).size >= 2
  const [contradictions, setContradictions] = useState<Contradiction[]>([])
  const [coverage, setCoverage] = useState<ContradictionCoverage | null>(null)
  const [review, setReview] = useState<ContradictionReview | null>(null)
  const [loading, setLoading] = useState(canCompare)
  const [analyzed, setAnalyzed] = useState(false)
  const [error, setError] = useState<string | null>(canCompare ? null : "At least two entries are required for a comparison.")
  const onAnalyzedRef = useRef(onAnalyzed)
  const onCloseRef = useRef(onClose)
  const dialogRef = useRef<HTMLDivElement>(null)
  const cancelRequestRef = useRef<(() => void) | null>(null)
  const requestKey = contradictionRequestKey(entries.map((entry) => entry.id))

  useEffect(() => {
    onAnalyzedRef.current = onAnalyzed
    onCloseRef.current = onClose
  }, [onAnalyzed, onClose])

  useEffect(() => {
    if (!isOpen) return
    const previous = document.activeElement as HTMLElement | null
    const overflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    dialogRef.current?.querySelector<HTMLButtonElement>("button")?.focus()
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        cancelRequestRef.current?.()
        onCloseRef.current()
      }
      if (event.key !== "Tab") return
      const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input, textarea, select, [tabindex=\"0\"]") ?? [])
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }
    document.addEventListener("keydown", keydown)
    return () => { document.removeEventListener("keydown", keydown); document.body.style.overflow = overflow; previous?.focus() }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return

    const entryIds = JSON.parse(requestKey) as string[]
    if (entryIds.length < 2) {
      return
    }
    const cancel = scheduleAbortableRequest(
      async (signal) => {
        const response = await fetch("/api/contradictions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entryIds }),
          signal,
        })
        const payload: unknown = await response.json().catch(() => null)
        if (!response.ok) {
          throw toApiClientError(response, payload, "Unable to analyze contradictions. Please try again.")
        }
        if (!payload || typeof payload !== "object" || !Array.isArray((payload as { contradictions?: unknown }).contradictions)) {
          throw new Error("Unable to read contradiction analysis results. Please try again.")
        }
        return payload as { contradictions: Contradiction[]; coverage?: ContradictionCoverage; review?: ContradictionReview }
      },
      {
        success: (data) => {
          setContradictions(data.contradictions)
          setCoverage(data.coverage || null)
          setReview(data.review || null)
          onAnalyzedRef.current?.()
        },
        error: (error) => {
          console.error("Contradiction analysis error:", error)
          if (error instanceof ApiClientError) {
            if (error.code === "UNAUTHORIZED") router.push("/auth/login")
            setError(toUserFacingErrorMessage(error, "Unable to analyze contradictions. Please try again."))
          } else {
            setError(error instanceof Error ? error.message : "Unknown error occurred")
          }
        },
        settled: () => {
          setLoading(false)
          setAnalyzed(true)
        },
      }
    )
    cancelRequestRef.current = cancel
    return () => {
      cancel()
      if (cancelRequestRef.current === cancel) cancelRequestRef.current = null
    }
  }, [isOpen, requestKey, router])

  const close = () => {
    cancelRequestRef.current?.()
    onClose()
  }


  const downloadReview = () => {
    if (!review) return
    const blob = new Blob([JSON.stringify(review, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `noesis-review-${review.generatedAt.slice(0, 10)}.json`
    document.body.appendChild(link)
    link.click()
    link.remove()
    // Allow the browser to consume the download before releasing the object URL.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="contradiction-title" className="desk-modal shadow-2xl w-full overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between p-6 border-b border-gray-100 bg-[#f0e7de]">
          <h2 id="contradiction-title" className="text-xl font-semibold text-[#522b1f] flex items-center gap-2">
            <GitCompareArrows className="w-5 h-5 text-primary" />
            Source comparison
          </h2>
          <button
            type="button"
            aria-label="Close contradiction analysis"
            onClick={close}
            className="text-primary hover:text-primary transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto bg-[#f5f3ed] flex-1">
          {coverage && !loading && !error ? (
            <div role="status" className={`mb-4 rounded-lg border p-4 text-sm ${coverage.complete ? "border-gray-200 bg-white text-gray-600" : "border-amber-300 bg-amber-50 text-amber-900"}`}>
              <p className="font-medium">{coverage.complete ? "Shared-tag comparison complete" : "Partial comparison"}</p>
              <p className="mt-1">
                Checked {coverage.analyzedPairs} of {coverage.candidatePairs} candidate pairs across {coverage.analyzedEntries} of {coverage.totalEntries} entries.
                {" "}Only entries sharing a nonempty topic tag are candidates; entries without shared tags were not compared.
              </p>
              {allEntries.length > entries.length ? <p className="mt-1">Your library has {allEntries.length} sources. This scan covers the {entries.length} most recent.</p> : null}
              {!coverage.complete ? (
                <p className="mt-1">
                  {coverage.skippedPairs - (coverage.sourceUnavailablePairs ?? 0)} pairs were skipped at the analysis limit; {coverage.sourceUnavailablePairs ?? 0} lack stored source text; {coverage.failedPairs} could not be checked because a request failed.
                  {" "}These pairs remain unchecked. Repeating the same scan checks the same candidates and does not resume from this limit.
                </p>
              ) : null}
              {!!coverage.rejectedEvidence && <p className="mt-1">{coverage.rejectedEvidence} proposed conflicts were omitted because both source quotes could not be matched.</p>}
              <p className="mt-1">Passage matching confirms where a quote came from, not whether the conflict is correct. Review both sources in context.</p>
              {!!coverage.excerptLimitedEntries && <p className="mt-1">{coverage.excerptLimitedEntries} sources exceed the excerpt limit. Only the first 6,000 characters are included in this analysis.</p>}
            </div>
          ) : null}
          {error ? (
            <div className="bg-red-50 border border-red-200 rounded-lg p-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-red-500 flex-shrink-0 mt-0.5" />
                <div className="flex-1">
                  <h3 className="font-semibold text-red-900 mb-2">Error</h3>
                  <p className="text-sm text-red-700">{error}</p>
                </div>
              </div>
            </div>
          ) : loading ? (
            <div className="flex flex-col items-center justify-center py-12 text-gray-500">
              <Loader2 className="w-8 h-8 animate-spin text-primary mb-3" />
              <p>Reading shared-topic source passages...</p>
            </div>
          ) : contradictions.length === 0 ? (
            <div className="text-center py-12 text-gray-500">
              {analyzed ? (
                <>
                  <p className="text-lg font-medium text-gray-700">No potential contradictions returned.</p>
                  <p className="text-sm mt-1">This comparison does not establish that your knowledge base is consistent.</p>
                </>
              ) : (
                <p>Waiting to analyze...</p>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-gray-600 mb-4 bg-white p-3 rounded border border-gray-200">
                Found <strong>{contradictions.length}</strong> potential conflicts. Reviewing these can help refine your
                mental models. They are saved to your <Link href="/dashboard/tensions" className="underline underline-offset-4">tension ledger</Link>, where you can record a verdict.
              </p>
              <SourceComparisonEvidence contradictions={contradictions} entries={entries} />
            </div>
          )}
        </div>

        <div className="p-4 border-t border-gray-100 bg-white flex flex-wrap items-center justify-end gap-3">
          {review && !loading && !error ? (
            <div className="mr-auto">
              <button type="button" onClick={downloadReview} className="px-3 py-2 text-sm font-medium text-orange-800 border border-[#d6b8a7] rounded-lg hover:bg-[#f0e7de]">
                Download review JSON
              </button>
              <p className="mt-1 text-xs text-gray-500">Includes stored source excerpts, matched quotes, and scan coverage.</p>
            </div>
          ) : null}
          <button
            onClick={close}
            className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 text-sm font-medium rounded-lg transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

// Closing or changing the selected IDs starts a fresh comparison. A keyed
// mount also cancels the old request before its results can reach the new view.
const ContradictionModal: React.FC<ContradictionModalProps> = (props) => {
  if (!props.isOpen) return null
  return <ContradictionDialog key={contradictionRequestKey(props.entries.map((entry) => entry.id))} {...props} />
}

export default ContradictionModal
