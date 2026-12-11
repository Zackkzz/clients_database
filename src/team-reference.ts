/** Reference snapshot of the Zoho Creator Teams report. IDs stay as strings. */
export const creatorTeams = {
  admin: { id: "3932750000201408035", name: "Admin" },
  serviceCI: {
    id: "3932750000198054124",
    name: "Service - C&I",
    serviceTeam: "commercialIndustrial",
  },
  channelSales: { id: "3932750000196993014", name: "Sales - Channel" },
  projectManagement: { id: "3932750000196146228", name: "Project Management" },
  callCentre: { id: "3932750000196146063", name: "Call Centre" },
  serviceProject: {
    id: "3932750000196146061",
    name: "Service - Project",
    serviceTeam: "project",
  },
  serviceResidential: {
    id: "3932750000196146059",
    name: "Service - Residential",
    serviceTeam: "residential",
  },
  sales: { id: "3932750000196146057", name: "Sales" },
} as const;

const serviceTeams = [
  creatorTeams.serviceCI,
  creatorTeams.serviceProject,
  creatorTeams.serviceResidential,
];

/** Match Deluge's case-sensitive name checks and identify Service teams by record ID. */
export function classifyTeam(teamId: string, teamName: string) {
  const teamCategory = teamName.includes("Sales")
    ? "sales"
    : teamName.includes("Service")
      ? "service"
      : "other";
  const serviceTeam =
    teamCategory === "service"
      ? serviceTeams.find((team) => team.id === teamId)?.serviceTeam ?? null
      : null;
  return { teamId, teamName, teamCategory, serviceTeam };
}
