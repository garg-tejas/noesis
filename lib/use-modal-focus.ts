import { useEffect, useRef, type RefObject } from "react"

const FOCUSABLE = "button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary, [tabindex=\"0\"]"

/** While open: focus moves into the dialog and stays there, Escape closes it, and focus returns on close. */
export function useModalFocus(dialogRef: RefObject<HTMLElement | null>, open: boolean, onEscape: () => void) {
  const onEscapeRef = useRef(onEscape)
  useEffect(() => {
    onEscapeRef.current = onEscape
  }, [onEscape])

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    const overflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    dialogRef.current?.querySelector<HTMLButtonElement>("button")?.focus()
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        onEscapeRef.current()
      }
      if (event.key !== "Tab") return
      const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      // A button that becomes disabled drops focus onto the page; bring it back inside.
      const outside = !dialogRef.current?.contains(document.activeElement)
      if (event.shiftKey && (outside || document.activeElement === first)) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && (outside || document.activeElement === last)) { event.preventDefault(); first?.focus() }
    }
    document.addEventListener("keydown", keydown)
    return () => {
      document.removeEventListener("keydown", keydown)
      document.body.style.overflow = overflow
      previous?.focus()
    }
  }, [dialogRef, open])
}
