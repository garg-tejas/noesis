import { notFound } from "next/navigation"

export default async function DesignPreviewPage() {
  if (process.env.NODE_ENV !== "development") notFound()
  const { ResearchDeskPreview } = await import("@/components/dev/ResearchDeskPreview")
  return <ResearchDeskPreview />
}
