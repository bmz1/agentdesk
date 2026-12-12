import type { Ticket } from "@agentdesk/contracts"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { Select } from "@/components/ui/input"
import { api } from "@/lib/api"
import { q } from "@/lib/queries"
import { cn } from "@/lib/utils"

/** Moves a ticket to another project. The daemon refuses while an agent or workflow is active on it. */
export const AssignProject = ({ ticket, className }: { ticket: Ticket; className?: string }) => {
  const qc = useQueryClient()
  const projects = useQuery(q.projects())
  const assign = useMutation({
    mutationFn: (projectId: string) => api.updateTicket(ticket.id, { projectId }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tickets"] }),
    onError: (e: Error) => toast.error("Couldn't change the ticket's project", { description: e.message })
  })
  return (
    <Select
      className={cn("min-w-0", className)}
      value={ticket.projectId}
      disabled={assign.isPending}
      aria-label={`Project for ${ticket.identifier}`}
      onChange={(e) => assign.mutate(e.target.value)}
      data-testid="assign-project"
    >
      {(projects.data ?? []).map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </Select>
  )
}
