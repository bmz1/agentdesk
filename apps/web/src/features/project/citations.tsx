import type { Citation, PinnedSource } from "@agentdesk/contracts"
import { ExternalLink, Paperclip } from "lucide-react"
import { toast } from "sonner"

export function Citations({ items, sources = [] }: { items: readonly Citation[]; sources?: readonly PinnedSource[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {items.map((c, index) => {
        const source = sources.find((s) => s.id === c.ref || s.ref === c.ref)
        const ref = source?.ref ?? c.ref
        const label = source?.title ?? ref
        const style =
          "inline-flex max-w-full items-center gap-1 rounded bg-bg-muted px-2 py-1 font-mono text-xs text-accent hover:underline wrap-anywhere"
        if (/^https?:\/\//i.test(ref))
          return (
            <a className={style} key={index} href={ref} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="size-3 shrink-0" />
              {label}
            </a>
          )
        if (source || c.excerpt)
          return (
            <details key={index} className="min-w-0">
              <summary className={style}>
                <Paperclip className="size-3 shrink-0" />
                {label}
              </summary>
              <p className="mt-2 whitespace-pre-wrap text-xs wrap-anywhere">{source?.rawSnapshot || source?.summary || c.excerpt || ref}</p>
            </details>
          )
        return (
          <button
            className={style}
            title={"Copy " + c.kind + " reference"}
            key={index}
            onClick={() =>
              void navigator.clipboard.writeText(ref).then(
                () => toast.success("Reference copied"),
                () => toast.error("Could not copy reference")
              )
            }
          >
            <Paperclip className="size-3 shrink-0" />
            {label}
          </button>
        )
      })}
    </div>
  )
}
