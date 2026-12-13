import { createFileRoute, redirect } from "@tanstack/react-router"
export const Route = createFileRoute("/projects/$projectId/")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/projects/$projectId/map", params, replace: true })
  }
})
