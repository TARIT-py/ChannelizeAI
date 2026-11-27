export const backupSizeLimit = 20_000_000;
export const backupProjectLimit = 500;

export function parseDraftBackup(source) {
  const backup = JSON.parse(source);
  const projects = Array.isArray(backup) ? backup : backup?.format === 'draftforge-backup-v1' ? backup.projects : null;
  if (!Array.isArray(projects) || !projects.length || projects.length > backupProjectLimit ||
      projects.some((project) => typeof project?.id !== 'string' || !project.id.trim() || project.id.length > 250)) {
    throw new Error('Choose a ChannelizeAI backup containing 1 to 500 saved drafts with valid IDs.');
  }
  return projects;
}
