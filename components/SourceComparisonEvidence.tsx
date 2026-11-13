import { AlertTriangle, ExternalLink } from "lucide-react"
import type { Contradiction, KnowledgeEntry } from "@/types"

/** Shared evidence presentation: this component never fetches or analyzes data. */
export function SourceComparisonEvidence({ contradictions, entries }: { contradictions: Contradiction[]; entries: KnowledgeEntry[] }) {
  return <div className="space-y-4">
              {contradictions.map((con, idx) => {
                const item1 = entries.find(entry => entry.id === con.item1_id)
                const item2 = entries.find(entry => entry.id === con.item2_id)
                if (!item1 || !item2) return null

                return (
                  <div key={idx} className="bg-white rounded-sm border border-border p-5">
                    <div className="flex items-start gap-3 mb-3">
                      <AlertTriangle className="w-5 h-5 text-primary flex-shrink-0 mt-0.5" />
                      <p className="text-gray-800 text-sm font-medium">{con.description}</p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
                      <div className="p-5 bg-[#f5f3ed] rounded-sm border border-border text-sm">
                        <div className="flex justify-between items-start mb-2">
                          <span className="font-semibold text-gray-700 truncate">{item1.author}</span>
                          {item1.originalUrl && (
                            <a
                              href={item1.originalUrl}
                              target="_blank"
                              rel="noreferrer"
                              aria-label="Open original source in a new tab" className="text-blue-500 hover:underline"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        {con.evidence ? <><p className="mb-2 font-medium text-gray-700">Matched source passage / Read in context</p><blockquote className="whitespace-pre-wrap text-gray-600">{con.evidence.source1.quote}</blockquote></> : <><p className="mb-2 text-gray-500">Summary context</p><p className="text-gray-600 line-clamp-3">{item1.distilled.core_ideas[0]}</p></>}
                      </div>

                      <div className="p-5 bg-[#f5f3ed] rounded-sm border border-border text-sm">
                        <div className="flex justify-between items-start mb-2">
                          <span className="font-semibold text-gray-700 truncate">{item2.author}</span>
                          {item2.originalUrl && (
                            <a
                              href={item2.originalUrl}
                              target="_blank"
                              rel="noreferrer"
                              aria-label="Open original source in a new tab" className="text-blue-500 hover:underline"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        {con.evidence ? <><p className="mb-2 font-medium text-gray-700">Matched source passage / Read in context</p><blockquote className="whitespace-pre-wrap text-gray-600">{con.evidence.source2.quote}</blockquote></> : <><p className="mb-2 text-gray-500">Summary context</p><p className="text-gray-600 line-clamp-3">{item2.distilled.core_ideas[0]}</p></>}
                      </div>
                    </div>
                  </div>
                )
              })}
  </div>
}
