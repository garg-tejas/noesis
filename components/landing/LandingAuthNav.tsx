"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { ArrowRight } from "lucide-react"
import { createClient } from "@/lib/supabase/client"

export function LandingAuthNav() {
  const [ready, setReady] = useState(false)
  const [signedIn, setSignedIn] = useState(false)

  useEffect(() => {
    const supabase = createClient()
    void supabase.auth.getUser().then(({ data: { user } }) => {
      setSignedIn(Boolean(user))
      setReady(true)
    }).catch(() => setReady(true))
  }, [])

  if (!ready) return <div className="h-9 w-32 bg-muted animate-pulse rounded-sm" aria-label="Checking session" role="status" />

  return <div className="flex items-center gap-3 sm:gap-5">
    {signedIn ? <Link href="/dashboard" className="desk-link desk-link-primary !py-2">Open desk <ArrowRight size={14} /></Link> : <>
      <Link href="/auth/login" className="text-sm text-muted-foreground hover:text-foreground">Sign in</Link>
      <Link href="/auth/sign-up" className="desk-link desk-link-primary !py-2 !px-3">Get started <ArrowRight size={14} className="hidden sm:block" /></Link>
    </>}
  </div>
}
