import Link from "next/link"
import { ArrowRight, BookOpen, GitCompareArrows, Search } from "lucide-react"
import { LandingAuthNav } from "@/components/landing/LandingAuthNav"
const productAlt = "The Noesis reading room: saved articles, videos and threads with their distilled ideas, topics and model scores"

export default function Page() {
  return (
    <div>
      <header className="border-b border-border px-6 md:px-12">
        <nav aria-label="Main navigation" className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-4 py-6">
          <Link href="/" className="font-display text-3xl tracking-tight">Noesis<span className="text-primary">.</span></Link>
          <LandingAuthNav />
        </nav>
      </header>
      <main>
        <section className="max-w-6xl mx-auto px-6 md:px-12 py-16 md:py-24 grid lg:grid-cols-[1.3fr_1fr] gap-16 items-start">
          <div>
            <p className="desk-label text-primary mb-7">A personal research desk</p>
            <h1 className="text-6xl md:text-8xl leading-[1.02] max-w-2xl">Keep the source.<br /><span className="italic text-primary">Develop the idea.</span></h1>
            <p className="text-lg leading-relaxed text-muted-foreground max-w-lg mt-8">A place for what you read, what you think, and where the two disagree. Turn saved articles, threads, and videos into a library you can return to.</p>
            <div className="flex flex-wrap gap-3 mt-9">
              <Link href="/auth/sign-up" className="desk-link desk-link-primary">Build your library <ArrowRight size={16} /></Link>
              <Link href="#method" className="desk-link">Explore the method</Link>
            </div>
            <p className="desk-label text-muted-foreground mt-10">Collect / Distill / Compare / Reconsider</p>
          </div>
          <aside className="border-y border-foreground pt-5 pb-7 mt-2" aria-label="How Noesis organizes research">
            <p className="desk-label text-muted-foreground mb-6">The reading desk / A working method</p>
            <div className="border-b border-border pb-7">
              <span className="desk-label text-primary">01 — Source</span>
              <h2 className="text-3xl mt-3 mb-3">Start with the original.</h2>
              <p className="text-sm leading-7 text-muted-foreground">Keep source links and available text alongside generated summaries. Your notes stay separate from the machine’s interpretation.</p>
            </div>
            <div className="border-b border-border py-7">
              <span className="desk-label text-primary">02 — Interpretation</span>
              <h2 className="text-3xl mt-3 mb-3">Find the useful thread.</h2>
              <p className="text-sm leading-7 text-muted-foreground">Read distilled ideas, organize by topic, and capture what the source makes you think.</p>
            </div>
            <div className="pt-7">
              <span className="desk-label text-primary">03 — Review</span>
              <h2 className="text-3xl mt-3 mb-3">Put claims side by side.</h2>
              <p className="text-sm leading-7 text-muted-foreground">Inspect proposed tensions with matched source passages and explicit scan coverage. A prompt to investigate, never a final verdict.</p>
            </div>
          </aside>
        </section>
        <figure aria-label="Product preview" className="max-w-6xl mx-auto px-6 md:px-12 pb-16 md:pb-24">
          <picture>
            <source media="(min-width: 640px)" srcSet="/reading-room.png" width={1280} height={860} />
            <img src="/reading-room-phone.png" alt={productAlt} width={780} height={1200} loading="lazy" className="w-full h-auto border border-border rounded-sm shadow-xl" />
          </picture>
          <figcaption className="desk-label text-muted-foreground mt-4">The reading room, shown with sample data</figcaption>
        </figure>
        <section id="method" className="bg-[#101720] text-[#f5f3ed] px-6 md:px-12 py-16 md:py-20">
          <div className="max-w-6xl mx-auto">
            <div className="flex flex-wrap justify-between gap-6 items-end border-b border-white/20 pb-9 mb-10">
              <h2 className="text-4xl md:text-5xl max-w-xl">A library with room<br />to change your mind.</h2>
              <p className="desk-label text-[#a4c3ff]">Designed for deliberate reading</p>
            </div>
            <div className="grid md:grid-cols-3 gap-10">
              {[{ Icon: BookOpen, title: "Your source index", text: "Collect source material, then revisit its core ideas and context. Generated quality scores are filtering aids, not measures of truth." }, { Icon: Search, title: "A retrievable memory", text: "Search saved material and personal notes. Narrow your library by source, topic, or a quality threshold without losing the original." }, { Icon: GitCompareArrows, title: "An evidence review", text: "Compare shared-topic sources, read matched passages, and download a review packet. Missing text and unchecked pairs stay visible." }].map(({ Icon, title, text }) => <article key={title}><Icon size={23} className="text-[#a4c3ff] mb-6" /><h3 className="text-2xl mb-4">{title}</h3><p className="text-sm leading-7 text-[#b9c3ce]">{text}</p></article>)}
            </div>
          </div>
        </section>
      </main>
      <footer className="max-w-6xl mx-auto px-6 md:px-12 py-8 flex flex-wrap justify-between gap-4 text-sm text-muted-foreground"><span className="font-display text-xl text-foreground">Noesis.</span><span>Read closely. Keep questioning.</span><Link href="/auth/login" className="underline underline-offset-4">Return to your desk</Link></footer>
    </div>
  )
}
