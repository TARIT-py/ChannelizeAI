import { readFile, stat } from 'node:fs/promises';
import { backupSizeLimit, parseDraftBackup } from '../public/draft-backup.js';
import { validateProjectDocument } from '../server/projects.js';

const [file, ...extra] = process.argv.slice(2);
if (!file || extra.length) {
  console.error('Usage: npm run drafts:check -- /path/to/channelizeai-projects.json');
  process.exit(1);
}
try {
  const info = await stat(file);
  if (!info.isFile() || info.size > backupSizeLimit) throw new Error('Choose a backup file under 20 MB.');
  const projects = parseDraftBackup(await readFile(file, 'utf8'));
  const seen = new Set();
  const issues = [];
  for (const [index, project] of projects.entries()) {
    try {
      if (seen.has(project.id)) throw new Error('Duplicate legacy ID.');
      seen.add(project.id);
      validateProjectDocument(project);
      if (Buffer.byteLength(JSON.stringify({ project, legacyId: project.id })) > 720 * 1024) {
        throw new Error('Project exceeds the cloud upload limit.');
      }
    } catch (error) {
      issues.push('Record ' + (index + 1) + ': ' + error.message);
    }
  }
  for (const issue of issues) console.error(issue);
  console.log((projects.length - issues.length) + '/' + projects.length + ' records passed preflight. No changes written.');
  if (issues.length) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof SyntaxError ? 'The backup is not valid JSON.'
    : error.code ? 'Could not read the backup file.' : error.message);
  process.exitCode = 1;
}
