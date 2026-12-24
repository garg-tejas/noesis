"use client"

import { useState, useEffect, useMemo, useCallback, useRef } from "react"
import {
    Search,
    Plus,
    Layout,
    Twitter,
    BookOpen,
    Youtube,
    GitCompareArrows,
    LogOut,
    Mail,
    Scale,
    Settings,
} from "lucide-react"
import dynamic from "next/dynamic"
import KnowledgeCard from "@/components/KnowledgeCard"
import { MeaningSearch } from "@/components/MeaningSearch"

const IngestionModal = dynamic(() => import("@/components/IngestionModal"), {
    ssr: false,
})

const ContradictionModal = dynamic(() => import("@/components/ContradictionModal"), {
    ssr: false,
})
import { DashboardSkeleton } from "@/components/ui/skeleton"
import {
    getEntries,
    getAllEntries,
    getDashboardBootstrap,
} from "@/services/storageService"
import { createClient } from "@/lib/supabase/client"
import { ApiClientError, toUserFacingErrorMessage } from "@/lib/api/client-errors"
import type {
    KnowledgeEntry,
    FilterState,
    DashboardStats,
} from "@/types"
import { useRouter } from "next/navigation"
import Link from "next/link"

const SEARCH_DEBOUNCE_MS = 300

export default function DashboardPage() {
    const router = useRouter()

    const [entries, setEntries] = useState<KnowledgeEntry[]>([])
    const [availableTags, setAvailableTags] = useState<string[]>([])
    const [currentPage, setCurrentPage] = useState(1)
    const [pagination, setPagination] = useState({
        page: 1,
        limit: 20,
        total: 0,
        totalPages: 0,
        hasMore: false,
    })
    const [isModalOpen, setIsModalOpen] = useState(false)
    const [isContradictionModalOpen, setIsContradictionModalOpen] = useState(false)
    const [allEntriesForContradictions, setAllEntriesForContradictions] = useState<KnowledgeEntry[]>([])
    const [userEmail, setUserEmail] = useState<string>("")
    const [isLoading, setIsLoading] = useState(true)
    const [isRefreshing, setIsRefreshing] = useState(false)
    const [isAuthenticated, setIsAuthenticated] = useState(false)
    const [queryError, setQueryError] = useState<string | null>(null)
    const [statsError, setStatsError] = useState<string | null>(null)
    const [dashboardStats, setDashboardStats] = useState<DashboardStats | null>(null)

    // Filter state
    const [filters, setFilters] = useState<FilterState>({
        searchQuery: "",
        minQualityScore: 0,
        selectedTags: [],
        sourceFilter: "all",
    })
    const [showLowQuality, setShowLowQuality] = useState(false)
    const [searchByIdea, setSearchByIdea] = useState(false)
    const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("")
    const entriesRequestIdRef = useRef(0)
    const entriesAbortControllerRef = useRef<AbortController | null>(null)
    const initialDashboardLoaded = useRef(false)
    const dashboardBootstrapStarted = useRef(false)

    const hasActiveFilters = useMemo(() => {
        return (
            filters.searchQuery.trim().length > 0 ||
            filters.minQualityScore > 0 ||
            filters.selectedTags.length > 0 ||
            filters.sourceFilter !== "all" ||
            showLowQuality
        )
    }, [filters, showLowQuality])

    useEffect(() => {
        const init = async () => {
            const supabase = createClient()
            const {
                data: { user },
            } = await supabase.auth.getUser()

            if (!user) {
                router.push("/auth/login")
                setIsLoading(false)
                return
            }

            setUserEmail(user.email || "")
            setIsAuthenticated(true)
        }
        init()
    }, [router])

    useEffect(() => {
        const timeoutId = setTimeout(() => {
            setDebouncedSearchQuery(filters.searchQuery.trim())
        }, SEARCH_DEBOUNCE_MS)

        return () => clearTimeout(timeoutId)
    }, [filters.searchQuery])

    const refreshData = useCallback(async () => {
        if (!isAuthenticated) return

        const requestId = entriesRequestIdRef.current + 1
        entriesRequestIdRef.current = requestId
        entriesAbortControllerRef.current?.abort()

        const abortController = new AbortController()
        entriesAbortControllerRef.current = abortController

        try {
            setIsRefreshing(true)
            setQueryError(null)

            const result = await getEntries({
                page: currentPage,
                limit: 20,
                searchQuery: debouncedSearchQuery,
                minQualityScore: filters.minQualityScore,
                selectedTags: filters.selectedTags,
                sourceFilter: filters.sourceFilter,
                showLowQuality,
            }, {
                signal: abortController.signal,
            })

            if (requestId !== entriesRequestIdRef.current || abortController.signal.aborted) {
                return
            }

            setEntries(result.data)
            setAvailableTags(result.availableTags)
            setPagination(result.pagination)
        } catch (error) {
            const isAbortError = error instanceof DOMException && error.name === "AbortError"
            if (isAbortError || abortController.signal.aborted || requestId !== entriesRequestIdRef.current) {
                return
            }

            console.error("Failed to load entries:", error)
            if (error instanceof ApiClientError && error.code === "UNAUTHORIZED") {
                router.push("/auth/login")
                return
            }
            if (error instanceof ApiClientError) {
                setQueryError(toUserFacingErrorMessage(error, "Failed to load entries"))
            } else {
                setQueryError("Failed to load entries. Please try again.")
            }
        } finally {
            if (requestId === entriesRequestIdRef.current) {
                setIsLoading(false)
                setIsRefreshing(false)
            }
        }
    }, [
        currentPage,
        debouncedSearchQuery,
        filters.minQualityScore,
        filters.selectedTags,
        filters.sourceFilter,
        isAuthenticated,
        router,
        showLowQuality,
    ])

    const fetchAndApplyDashboardBootstrap = useCallback(async () => {
        const result = await getDashboardBootstrap({
            page: currentPage,
            limit: 20,
            searchQuery: debouncedSearchQuery,
            minQualityScore: filters.minQualityScore,
            selectedTags: filters.selectedTags,
            sourceFilter: filters.sourceFilter,
            showLowQuality,
        })
        setEntries(result.entries.data)
        setAvailableTags(result.entries.availableTags)
        setPagination(result.entries.pagination)
        setDashboardStats(result.stats)
    }, [
        currentPage,
        debouncedSearchQuery,
        filters.minQualityScore,
        filters.selectedTags,
        filters.sourceFilter,
        showLowQuality,
    ])

    useEffect(() => {
        if (!isAuthenticated) {
            initialDashboardLoaded.current = false
            dashboardBootstrapStarted.current = false
            return
        }

        if (!initialDashboardLoaded.current) {
            if (dashboardBootstrapStarted.current) return
            dashboardBootstrapStarted.current = true
            void (async () => {
                try {
                    setIsRefreshing(true)
                    setQueryError(null)
                    setStatsError(null)
                    await fetchAndApplyDashboardBootstrap()
                    initialDashboardLoaded.current = true
                } catch (error) {
                    initialDashboardLoaded.current = false
                    console.error("Failed to bootstrap dashboard:", error)
                    if (error instanceof ApiClientError && error.code === "UNAUTHORIZED") {
                        router.push("/auth/login")
                        return
                    }
                    if (error instanceof ApiClientError) {
                        setQueryError(toUserFacingErrorMessage(error, "Failed to load dashboard."))
                        setStatsError(toUserFacingErrorMessage(error, "Unable to load dashboard insights right now."))
                    } else {
                        setQueryError("Failed to load dashboard. Please try again.")
                        setStatsError("Unable to load dashboard insights right now.")
                    }
                } finally {
                    dashboardBootstrapStarted.current = false
                    setIsLoading(false)
                    setIsRefreshing(false)
                }
            })()
            return
        }

        void refreshData()
    }, [isAuthenticated, refreshData, fetchAndApplyDashboardBootstrap, router])

    useEffect(() => {
        return () => {
            entriesAbortControllerRef.current?.abort()
        }
    }, [])

    const handleDataMutation = useCallback(() => {
        void (async () => {
            try {
                setIsRefreshing(true)
                setQueryError(null)
                setStatsError(null)
                await fetchAndApplyDashboardBootstrap()
            } catch (error) {
                console.error("Failed to refresh dashboard after change:", error)
                if (error instanceof ApiClientError && error.code === "UNAUTHORIZED") {
                    router.push("/auth/login")
                    return
                }
                if (error instanceof ApiClientError) {
                    setQueryError(toUserFacingErrorMessage(error, "Failed to refresh dashboard."))
                } else {
                    setQueryError("Failed to refresh dashboard. Please try again.")
                }
            } finally {
                setIsRefreshing(false)
            }
        })()
    }, [fetchAndApplyDashboardBootstrap, router])

    const handleLogout = async () => {
        const supabase = createClient()
        await supabase.auth.signOut()
        router.push("/")
        router.refresh()
    }

    const toggleTag = useCallback((tag: string) => {
        setCurrentPage(1)
        setFilters((prev) => {
            const selectedTagsSet = new Set(prev.selectedTags)
            if (selectedTagsSet.has(tag)) {
                selectedTagsSet.delete(tag)
            } else {
                selectedTagsSet.add(tag)
            }
            return {
                ...prev,
                selectedTags: Array.from(selectedTagsSet),
            }
        })
    }, [])

    const openComparison = async () => {
        try {
            setQueryError(null)
            setAllEntriesForContradictions(await getAllEntries())
            setIsContradictionModalOpen(true)
        } catch (error) {
            if (error instanceof ApiClientError && error.code === "UNAUTHORIZED") {
                router.push("/auth/login")
                return
            }
            setQueryError(error instanceof ApiClientError ? toUserFacingErrorMessage(error, "Unable to load sources for comparison.") : "Unable to load sources for comparison.")
        }
    }

    const showMeaningSearch = searchByIdea && debouncedSearchQuery.length >= 2
    const meaningMinQuality = Math.max(filters.minQualityScore, showLowQuality ? 0 : 40)

    if (isLoading) return <DashboardSkeleton />

    return (
        <div className="noesis-shell">
            <aside className="desk-sidebar">
                <div><Link href="/" className="font-display text-3xl">Noesis<span className="text-[#a4c3ff]">.</span></Link><p className="desk-label mt-2">Your research desk</p></div>
                <div>
                    <p className="desk-label mb-3">Source index</p>
                    <nav aria-label="Library source filters">
                        {([{ value: "all", label: "All sources", Icon: Layout }, { value: "twitter", label: "Threads / X", Icon: Twitter }, { value: "blog", label: "Articles", Icon: BookOpen }, { value: "youtube", label: "Video", Icon: Youtube }, { value: "substack", label: "Substack", Icon: Mail }] as const).map(({ value, label, Icon }) => <button key={value} type="button" aria-pressed={filters.sourceFilter === value} className="desk-nav-button" onClick={() => { setCurrentPage(1); setFilters(f => ({ ...f, sourceFilter: value })) }}><Icon size={16} />{label}</button>)}
                    </nav>
                </div>
                <div className="border-y border-[#34404d] py-5">
                    <p className="desk-label mb-3">Cross-source research</p>
                    <button type="button" onClick={openComparison} className="desk-nav-button !text-[#a4c3ff]"><GitCompareArrows size={17} />Compare source claims</button>
                    <Link href="/dashboard/tensions" className="desk-nav-button"><Scale size={17} />Review tensions</Link>
                    <p className="text-xs leading-5 text-[#a4b1bf] mt-3">Review shared-topic sources side by side, with source passages and explicit scan coverage.</p>
                </div>
                <div className="desk-sidebar-filters space-y-6">
                    <div><label htmlFor="quality-threshold" className="desk-label flex justify-between mb-4">Model score minimum <span>{filters.minQualityScore}</span></label><input id="quality-threshold" type="range" min="0" max="100" step="5" value={filters.minQualityScore} onChange={e => { setCurrentPage(1); setFilters(f => ({ ...f, minQualityScore: Number(e.target.value) })) }} className="w-full accent-[#a4c3ff]" /><label className="flex gap-2 items-center text-xs text-[#c5ced7] mt-3"><input type="checkbox" checked={showLowQuality} onChange={e => { setCurrentPage(1); setShowLowQuality(e.target.checked) }} />Include scores below 40</label><p className="text-[11px] leading-5 text-[#a4b1bf] mt-3">Generated scores help sort the library; they do not verify a source.</p></div>
                    <div><p className="desk-label mb-3">Topics</p><div className="flex flex-wrap gap-2">{availableTags.length ? availableTags.map(tag => <button key={tag} type="button" aria-pressed={filters.selectedTags.includes(tag)} onClick={() => toggleTag(tag)} className={`source-tag ${filters.selectedTags.includes(tag) ? "!bg-[#a4c3ff] !text-[#101720] !border-[#a4c3ff]" : "!border-[#34404d] text-[#c5ced7]"}`}>{tag}</button>) : <span className="text-xs text-[#a4b1bf]">Topics appear when you add sources.</span>}</div></div>
                </div>
                <div className="desk-account mt-auto pt-6 border-t border-[#34404d] space-y-3">
                    <p className="text-xs text-[#a4b1bf] truncate" title={userEmail}>{userEmail}</p>
                    <Link href="/dashboard/integrations" className="flex items-center gap-2 text-xs text-[#c5ced7]"><Settings size={14} />Source integrations</Link>
                    <button onClick={handleLogout} className="flex items-center gap-2 text-xs text-[#c5ced7]"><LogOut size={14} />Sign out</button>
                </div>
            </aside>
            <main className="desk-workspace" id="library">
                <header className="desk-masthead">
                    <div><p className="desk-label text-primary mb-3">Library / Working collection</p><h1 className="text-4xl md:text-5xl">The reading room</h1><p className="text-sm text-muted-foreground mt-3">{showMeaningSearch ? "Ranked by keywords and meaning" : <>{pagination.total} {pagination.total === 1 ? "source" : "sources"}{hasActiveFilters ? " in this view" : " to think with"}</>}</p></div>
                    <button onClick={() => setIsModalOpen(true)} className="desk-link desk-link-primary"><Plus size={17} />Add a source</button>
                </header>
                <section aria-label="Library overview" className="desk-stats">
                    {[{ label: "Saved sources", value: dashboardStats?.totalEntries }, { label: "Model score / 100", value: dashboardStats?.averageQualityScore }, { label: "Favorites", value: dashboardStats?.favoriteEntries }, { label: "Tracked tensions", value: dashboardStats?.contradictionCount }].map(stat => <div key={stat.label}><p className="desk-label text-muted-foreground">{stat.label}</p><p className="font-display text-3xl mt-2">{stat.value ?? "—"}</p></div>)}
                </section>
                {queryError ? <div role="alert" className="border border-red-200 bg-red-50 p-4 mb-5 text-sm text-red-800">{queryError}<button className="ml-3 underline" onClick={() => handleDataMutation()}>Retry</button></div> : null}
                {statsError ? <p role="status" className="text-sm text-primary mb-5">{statsError}</p> : null}
                <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
                    <label className="relative flex-1 min-w-0 max-w-xl"><span className="sr-only">Search sources and personal notes</span><Search size={17} className="absolute left-3 top-3.5 text-muted-foreground" /><input type="search" value={filters.searchQuery} onChange={e => { setCurrentPage(1); setFilters(f => ({ ...f, searchQuery: e.target.value })) }} placeholder="Search sources, ideas, and notes..." className="w-full border border-border rounded-sm bg-card pl-10 pr-3 py-3 text-sm" /></label>
                    <label className="flex gap-2 items-center text-xs text-muted-foreground"><input type="checkbox" checked={searchByIdea} onChange={e => setSearchByIdea(e.target.checked)} />Search by meaning</label>
                    {hasActiveFilters ? <button className="text-xs underline underline-offset-4" onClick={() => { setCurrentPage(1); setShowLowQuality(false); setFilters({ searchQuery: "", minQualityScore: 0, selectedTags: [], sourceFilter: "all" }) }}>Clear filters</button> : null}
                    <p role="status" className="desk-label text-muted-foreground">{isRefreshing ? "Updating sources..." : "Read / Interpret / Annotate"}</p>
                </div>
                {showMeaningSearch ? <MeaningSearch key={`${debouncedSearchQuery}|${filters.sourceFilter}|${meaningMinQuality}`} query={debouncedSearchQuery} sourceFilter={filters.sourceFilter} minQualityScore={meaningMinQuality} onUpdate={handleDataMutation} /> : <>
                <section aria-label="Saved sources" aria-busy={isRefreshing}>
                    {pagination.total === 0 && !queryError ? <div className="border-y border-border py-16 max-w-2xl"><BookOpen size={28} className="text-primary mb-6" /><h2 className="text-3xl">{hasActiveFilters ? "No sources in this view." : "Begin with something worth reading."}</h2><p className="text-muted-foreground leading-7 mt-4">{hasActiveFilters ? "Try a different topic, score threshold, or search phrase." : "Save an article, a thread, or a video. Keep the source, distill the ideas, and add your own interpretation."}</p>{!hasActiveFilters ? <button onClick={() => setIsModalOpen(true)} className="desk-link desk-link-primary mt-6">Add your first source <Plus size={16} /></button> : null}</div> : entries.map(entry => <KnowledgeCard key={entry.id} entry={entry} onUpdate={handleDataMutation} searchQuery={filters.searchQuery} />)}
                </section>
                {pagination.totalPages > 1 ? <nav aria-label="Source pagination" className="flex items-center justify-between gap-3 border-t border-border py-6 mt-6"><button className="desk-link disabled:opacity-40" onClick={() => setCurrentPage(Math.max(pagination.page - 1, 1))} disabled={pagination.page <= 1 || isRefreshing}>Previous</button><span className="desk-label">{pagination.page} / {pagination.totalPages}</span><button className="desk-link disabled:opacity-40" onClick={() => setCurrentPage(pagination.page + 1)} disabled={!pagination.hasMore || isRefreshing}>Next</button></nav> : null}
                </>}
                {dashboardStats ? <details className="border-t border-border mt-10 py-5 text-sm text-muted-foreground"><summary className="cursor-pointer desk-label">Collection composition</summary><div className="flex flex-wrap gap-x-7 gap-y-3 mt-5"><span>Threads: {dashboardStats.sourceBreakdown.twitter}</span><span>Articles: {dashboardStats.sourceBreakdown.blog}</span><span>Video: {dashboardStats.sourceBreakdown.youtube}</span><span>Substack: {dashboardStats.sourceBreakdown.substack}</span><span>Other: {dashboardStats.sourceBreakdown.other}</span></div><p className="mt-4">Model score bands: high {dashboardStats.qualityBands.high}, medium {dashboardStats.qualityBands.medium}, low {dashboardStats.qualityBands.low}</p><div className="flex flex-wrap gap-2 mt-4">{dashboardStats.topTags.map(item => <button key={item.tag} className="source-tag" onClick={() => toggleTag(item.tag)}>{item.tag} / {item.count}</button>)}</div></details> : null}
            </main>
            <IngestionModal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} onSuccess={handleDataMutation} />
            <ContradictionModal isOpen={isContradictionModalOpen} onClose={() => { setIsContradictionModalOpen(false); setAllEntriesForContradictions([]) }} onAnalyzed={handleDataMutation} entries={allEntriesForContradictions} />
        </div>
    )
}
