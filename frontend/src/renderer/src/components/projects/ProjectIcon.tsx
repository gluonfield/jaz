import { Folder, Lock, Users } from 'lucide-react'
import type { Project } from '@/lib/api/projects'

export function ProjectIcon({ project }: { project: Project }) {
  const Icon = project.visibility === 'private' ? Lock : project.visibility === 'team' ? Users : Folder
  return (
    <span className="grid size-[18px] shrink-0 place-items-center">
      <Icon size={15} className="text-ink-2" />
    </span>
  )
}
