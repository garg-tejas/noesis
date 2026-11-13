/** Client request lifecycle without a React or network dependency. */
export function contradictionRequestKey(entryIds: string[]): string {
  return JSON.stringify([...new Set(entryIds)].sort())
}

export function scheduleAbortableRequest<T>(
  request: (signal: AbortSignal) => Promise<T>,
  callbacks: {
    success: (value: T) => void
    error: (error: unknown) => void
    settled: () => void
  }
): () => void {
  const controller = new AbortController()
  let active = true

  // React strict-mode setup/cleanup/setup occurs before this microtask. A
  // discarded setup therefore never sends its request in the first place.
  void Promise.resolve().then(async () => {
    if (!active) return
    try {
      const value = await request(controller.signal)
      if (active) callbacks.success(value)
    } catch (error) {
      if (active) callbacks.error(error)
    } finally {
      if (active) callbacks.settled()
    }
  })

  return () => {
    active = false
    controller.abort()
  }
}
