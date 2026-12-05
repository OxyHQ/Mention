import { config } from '../../config';
import {
  expireIfDue,
  getJobById,
  getJobBySlug,
  toMentionJobPosting,
} from '../../db/jobs/jobRepository';
import { buildJobPostingJsonLd, resolveHiringOrganization } from '../jobsBoard/clarityJobsAdapter';
import type { OgData } from './webShellRenderer';

const DESCRIPTION_LENGTH = 200;

/**
 * The head of a job's public page, or `null` for a path that is no public job
 * (the app's own `/jobs/…` screens, a draft).
 *
 * A published job carries the same `schema.org/JobPosting` Mention hands Clarity
 * at ingest. Clarity re-reads this page, and a page without it reads as a
 * withdrawn listing: the job is closed and drops out of every search, oxy.so's
 * careers page included. So an employer that cannot be resolved is a failure to
 * retry, never a page that names the account id as the employer.
 */
export async function loadJobPageOg(idOrSlug: string): Promise<OgData | null> {
  const found = (await getJobById(idOrSlug)) ?? (await getJobBySlug(idOrSlug));
  if (!found) return null;
  const row = expireIfDue(found);
  if (row.status === 'draft') return null;

  const job = toMentionJobPosting(row);
  const organization = await resolveHiringOrganization(job.employerOxyUserId);
  if (organization.name === job.employerOxyUserId) {
    throw new Error('The employer of this job could not be resolved');
  }

  const brand = config.deployment?.branding.name ?? 'Mention';
  const text = job.description.replace(/\s+/g, ' ').trim();
  const published = job.status === 'published';
  return {
    title: `${job.title} · ${organization.name} on ${brand}`,
    description:
      text.length > DESCRIPTION_LENGTH
        ? `${text.slice(0, DESCRIPTION_LENGTH - 1).trimEnd()}…`
        : text,
    url: job.canonicalUrl,
    type: 'website',
    robots: published ? 'index,follow' : 'noindex,nofollow',
    ...(published ? { jsonLd: buildJobPostingJsonLd(job, organization) } : {}),
  };
}
