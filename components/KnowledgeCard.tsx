"use client"

import type React from "react"
import { useState, useRef, useEffect, useCallback, memo } from "react"
import type { KnowledgeEntry } from "../types"
import {
  ExternalLink,
  Trash2,
  ChevronDown,
  ChevronUp,
  Star,
  PenLine,
  Save,
} from "lucide-react"
import { deleteEntry, updateEntry } from "../services/storageService"

/** What a card changed about its entry, or null when it deleted the entry. */
export type EntryChange = Pick<Partial<KnowledgeEntry>, "isFavorite" | "userNotes"> | null

interface KnowledgeCardProps {
  entry: KnowledgeEntry
  onUpdate: (change: EntryChange) => void
  searchQuery?: string
  readOnly?: boolean
}

// Keep server and first client render identical regardless of host/browser locale.
const sourceDateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
})

const KnowledgeCard: React.FC<KnowledgeCardProps> = memo(({ entry, onUpdate, searchQuery, readOnly = false }) => {
  const [isExpanded, setIsExpanded] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [noteText, setNoteText] = useState(entry.userNotes || "")
  // Compared with the text on screen, so words typed while a save is running still count as unsaved.
  const [savedNote, setSavedNote] = useState(noteText)
  const isNoteDirty = noteText !== savedNote
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const { distilled } = entry
  const isLowQuality = distilled.quality_score < 40
  const createdDate = new Date(entry.createdAt)
  const hasCreatedDate = Number.isFinite(createdDate.getTime())
  const createdDateIso = hasCreatedDate ? createdDate.toISOString() : undefined
  const createdDateLabel = hasCreatedDate ? sourceDateFormatter.format(createdDate) : "Date not recorded"

  // Auto-resize textarea
  useEffect(() => {
    if (isExpanded && textareaRef.current) {
      textareaRef.current.style.height = "auto"
      textareaRef.current.style.height = textareaRef.current.scrollHeight + "px"
    }
  }, [noteText, isExpanded])

  const handleFavorite = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation()
    setActionError(null)
    if (readOnly) return
    try {
      const change = { isFavorite: !entry.isFavorite }
      await updateEntry(entry.id, change)
      onUpdate(change)
    } catch (error) {
      setActionError("Could not update the favorite. Please try again.")
    }
  }, [entry.id, entry.isFavorite, onUpdate, readOnly])

  const handleDelete = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation()
    setActionError(null)
    if (readOnly) return
    if (confirm("Are you sure you want to delete this insight?")) {
      try {
        await deleteEntry(entry.id)
        onUpdate(null)
      } catch (error) {
        setActionError("Could not delete this source. Please try again.")
      }
    }
  }, [entry.id, onUpdate, readOnly])

  const handleSaveNote = useCallback(async () => {
    if (!readOnly && isNoteDirty) {
      setActionError(null)
      try {
        await updateEntry(entry.id, { userNotes: noteText })
        setSavedNote(noteText)
        onUpdate({ userNotes: noteText })
      } catch (error) {
        setActionError("Could not save your note. Your text is still here; please retry.")
      }
    }
  }, [entry.id, isNoteDirty, noteText, onUpdate, readOnly])

  const handleNoteChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setNoteText(e.target.value)
  }, [])

  const handleBadgeClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    setActionError(null)
    setIsExpanded(true)
    // Small delay to allow render before focusing
    setTimeout(() => {
      textareaRef.current?.focus()
      textareaRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })
    }, 100)
  }, [])

  const isNoteMatch = Boolean(searchQuery && noteText.toLowerCase().includes(searchQuery.toLowerCase()))
  const sourceLabel = entry.sourceType === "twitter" ? "Thread / X" : entry.sourceType === "youtube" ? "Video" : entry.sourceType === "substack" ? "Substack" : entry.sourceType === "blog" ? "Article" : "Source"

  return (
    <article className="source-card">
      <div className="source-card-summary">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <p className="desk-label text-muted-foreground flex flex-wrap gap-x-3 gap-y-1"><span className="text-primary">{sourceLabel}</span><span>{entry.author || "Author not recorded"}</span><time dateTime={createdDateIso} title={createdDateIso ? `${createdDateIso} (UTC)` : undefined}>{createdDateLabel}</time></p>
          <div className="source-card-actions">
            <button type="button" aria-label={entry.isFavorite ? "Remove from favorites" : "Save to favorites"} aria-pressed={entry.isFavorite} onClick={handleFavorite} disabled={readOnly} className={entry.isFavorite ? "text-primary" : "text-muted-foreground"}><Star size={15} fill={entry.isFavorite ? "currentColor" : "none"} /></button>
            {entry.originalUrl ? <a href={entry.originalUrl} target="_blank" rel="noreferrer" aria-label="Open original source in a new tab"><ExternalLink size={15} /></a> : null}
            <button type="button" onClick={handleDelete} disabled={readOnly} aria-label="Delete this source" className="text-muted-foreground hover:text-destructive"><Trash2 size={15} /></button>
          </div>
        </div>
        <h3 className="max-w-3xl">{distilled.core_ideas[0] || "Untitled source"}</h3>
        <p className="text-sm leading-7 text-muted-foreground mt-3 max-w-3xl line-clamp-2">{distilled.context || "No distilled context available."}</p>
        <div className="flex flex-wrap items-center justify-between gap-4 mt-5">
          <div className="flex flex-wrap items-center gap-2">{distilled.tags.slice(0, 5).map(tag => <span key={tag} className="source-tag">{tag}</span>)}{entry.userNotes ? <button type="button" onClick={handleBadgeClick} className={`source-tag inline-flex items-center gap-1 ${isNoteMatch ? "bg-primary text-white" : "text-primary"}`}><PenLine size={12} />Your notes</button> : null}</div>
          <span className={`desk-label ${isLowQuality ? "text-destructive" : "text-muted-foreground"}`} title="Model-generated filtering score; does not verify source accuracy">Model score {Math.round(distilled.quality_score)}/100{isLowQuality ? " / low" : ""}</span>
        </div>
      </div>
      {actionError ? <p role="alert" className="px-6 pb-4 text-sm text-destructive">{actionError}</p> : null}
      <button type="button" onClick={() => setIsExpanded(!isExpanded)} aria-expanded={isExpanded} aria-controls={`source-details-${entry.id}`} className="flex items-center justify-between gap-3 w-full border-t border-border px-6 py-3 text-xs font-medium text-muted-foreground hover:bg-muted/50"><span>{isExpanded ? "Close reading notes" : "Open source, ideas & notes"}</span>{isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</button>
      {isExpanded ? <div id={`source-details-${entry.id}`} className="source-card-details">
        <div className="space-y-7">
          <section><h4 className="desk-label !font-mono text-primary mb-3">Context</h4><p className="text-muted-foreground mb-6">{distilled.context || "No context was returned."}</p><h4 className="desk-label !font-mono text-primary mb-3">Machine interpretation / Core ideas</h4><ol className="space-y-3">{distilled.core_ideas.map((idea, index) => <li key={index} className="flex gap-4"><span className="font-mono text-xs text-muted-foreground mt-1">{String(index + 1).padStart(2, "0")}</span><span>{idea}</span></li>)}</ol></section>
          {distilled.actionables.length ? <section className="border-t border-border pt-5"><h4 className="desk-label !font-mono text-primary mb-3">Suggested next steps</h4><ul className="list-disc pl-4 space-y-2">{distilled.actionables.map((action, index) => <li key={index}>{action}</li>)}</ul></section> : null}
          <details className="border-t border-border pt-4"><summary className="desk-label cursor-pointer">Stored source text</summary><p className="whitespace-pre-wrap break-words text-muted-foreground mt-4 max-h-80 overflow-y-auto">{entry.rawText || "No source text is stored for this entry. Open the original link to inspect it."}</p></details>
        </div>
        <section className="border-t md:border-t-0 md:border-l border-border pt-5 md:pt-0 md:pl-7"><div className="flex justify-between items-center gap-3 mb-3"><label htmlFor={`notes-${entry.id}`} className="desk-label text-primary">Your interpretation</label>{isNoteDirty ? <span className="text-xs text-primary">Unsaved</span> : <span className="text-xs text-muted-foreground">Notes</span>}</div><textarea id={`notes-${entry.id}`} ref={textareaRef} value={noteText} readOnly={readOnly} onChange={handleNoteChange} onBlur={handleSaveNote} placeholder="What do you agree with? What needs another source?" className={`w-full min-h-40 p-3 text-sm leading-7 border rounded-sm bg-background resize-y ${isNoteMatch ? "border-primary" : "border-border"}`} /><p className="text-xs text-muted-foreground mt-2">{readOnly ? "Read-only component preview. No notes are saved." : "Saves when you leave the field."}</p>{isNoteDirty ? <button type="button" onClick={handleSaveNote} className="desk-link mt-3"><Save size={14} />Save note</button> : null}</section>
      </div> : null}
    </article>
  )
})

KnowledgeCard.displayName = "KnowledgeCard"
export default KnowledgeCard
