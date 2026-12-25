"use client"

import React from "react"

interface SkeletonProps {
  className?: string
}

export const Skeleton: React.FC<SkeletonProps> = ({ className = "" }) => {
  return (
    <div
      className={`animate-pulse bg-muted border-2 border-foreground/10 ${className}`}
      aria-hidden="true"
    />
  )
}

export const KnowledgeCardSkeleton: React.FC = () => {
  return (
    <div className="bg-card border-4 border-foreground/20 shadow-[6px_6px_0px_0px_rgba(0,0,0,0.1)] overflow-hidden">
      <div className="p-6 flex items-start gap-4">
        <Skeleton className="flex-shrink-0 w-16 h-16" />

        <div className="flex-grow space-y-3">
          <div className="flex items-center gap-2">
            <Skeleton className="h-6 w-20" />
            <Skeleton className="h-6 w-32" />
          </div>

          <Skeleton className="h-7 w-3/4" />
          <Skeleton className="h-7 w-1/2" />

          <div className="flex flex-wrap gap-2 pt-2">
            <Skeleton className="h-6 w-16" />
            <Skeleton className="h-6 w-20" />
            <Skeleton className="h-6 w-24" />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <Skeleton className="w-8 h-8" />
          <Skeleton className="w-8 h-8" />
          <Skeleton className="w-8 h-8" />
        </div>
      </div>

      <div className="px-6 pb-6">
        <Skeleton className="h-16 w-full" />
      </div>

      <div className="w-full py-3 bg-foreground/5 border-t-4 border-foreground/10" />
    </div>
  )
}

interface KnowledgeGridSkeletonProps {
  count?: number
}

export const KnowledgeGridSkeleton: React.FC<KnowledgeGridSkeletonProps> = ({ count = 6 }) => {
  return (
    <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }).map((_, i) => (
        <KnowledgeCardSkeleton key={i} />
      ))}
    </div>
  )
}

export const SidebarSkeleton: React.FC = () => {
  return (
    <div className="w-80 bg-sidebar border-r-4 border-foreground p-6 space-y-6">
      <div className="flex items-center gap-3 mb-8">
        <Skeleton className="w-8 h-8" />
        <Skeleton className="h-8 w-32" />
      </div>

      <div className="space-y-2">
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-10 w-full" />
      </div>

      <Skeleton className="h-12 w-full" />

      {[1, 2, 3].map((i) => (
        <div key={i} className="space-y-3">
          <Skeleton className="h-5 w-24" />
          <div className="space-y-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-3/4" />
          </div>
        </div>
      ))}

      <div className="space-y-3">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-2 w-full" />
        <Skeleton className="h-6 w-20" />
      </div>
    </div>
  )
}

export const DashboardSkeleton: React.FC = () => {
  return (
    <div className="flex min-h-screen bg-background">
      <SidebarSkeleton />
      <div className="flex-1 p-8">
        <div className="mb-8 space-y-3">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-6 w-96" />
        </div>

        <KnowledgeGridSkeleton count={6} />
      </div>
    </div>
  )
}
