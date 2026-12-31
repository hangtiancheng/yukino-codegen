import { listTeamNames, readTeamFile, SharedTaskStore, teamDir } from "@yukino.js/yukino/teams";

export type TeamVo = Readonly<{
  name: string;
  mode: string;
  description?: string | undefined;
  memberCount: number;
  members: ReadonlyArray<{
    name: string;
    active: boolean;
    agentType?: string | undefined;
  }>;
}>;

export type TeamTaskVo = Readonly<{
  id: string;
  title: string;
  status: string;
  assignee: string;
}>;

export const listTeams = (workDir: string): TeamVo[] => {
  const result: TeamVo[] = [];
  for (const dirName of listTeamNames(workDir)) {
    const teamFile = readTeamFile(workDir, dirName);
    if (teamFile === null) continue;
    result.push({
      memberCount: teamFile.members.length,
      members: teamFile.members.map((member) => ({
        active: member.isActive === true,
        name: member.name,
        ...(member.agentType !== undefined && { agentType: member.agentType }),
      })),
      mode: "in-process",
      name: teamFile.name,
      ...(teamFile.description !== undefined && {
        description: teamFile.description,
      }),
    });
  }
  return result;
};

export const listTeamTasks = (workDir: string, teamName: string): TeamTaskVo[] => {
  if (!teamName.trim() || teamName === "." || teamName === ".." || /[\\/\0]/u.test(teamName))
    return [];
  const store = new SharedTaskStore(teamDir(workDir, teamName));
  return store.listTasks().map((task) => ({
    assignee: task.owner ?? "",
    id: task.id,
    status: task.status,
    title: task.subject,
  }));
};
