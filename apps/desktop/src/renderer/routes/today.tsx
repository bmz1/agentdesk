import { createFileRoute } from "@tanstack/react-router"
import { TodayView } from "@/features/today/today-view"
import { q } from "@/lib/queries"

export const Route = createFileRoute("/today")({
  loader: ({ context }) => context.queryClient.ensureQueryData(q.approvals(true)),
  component: TodayView
})
