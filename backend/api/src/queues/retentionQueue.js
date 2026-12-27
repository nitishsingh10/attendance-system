/**
 * @fileoverview BullMQ background job queue & worker for privacy retention enforcement.
 * Periodically purges expired biometric templates and temporary review evidence references
 * per Section 10 ("Establish retention and deletion periods for biometric templates and temporary images").
 */
import { Queue, Worker } from 'bullmq';
import { lt, and, isNotNull, eq } from 'drizzle-orm';
import { redis } from '../services/redisService.js';
import { db } from '../db/index.js';
import {
  biometricTemplates,
  attendanceRecords,
  attendanceEvidence,
  students,
} from '../db/schema.js';
import { logger } from '../utils/logger.js';

export const RETENTION_QUEUE_NAME = 'privacy-retention';

export const retentionQueue = new Queue(RETENTION_QUEUE_NAME, {
  connection: redis,
});

export function startRetentionWorker() {
  const worker = new Worker(
    RETENTION_QUEUE_NAME,
    async (job) => {
      const now = new Date();
      if (job.name === 'purge-expired-biometrics') {
        const deleted = await db
          .delete(biometricTemplates)
          .where(lt(biometricTemplates.retentionExpiresAt, now))
          .returning({ studentId: biometricTemplates.studentId });

        for (const row of deleted) {
          await db
            .update(students)
            .set({ faceEnrolled: false, faceEnrolledAt: null, updatedAt: now })
            .where(eq(students.userId, row.studentId));
          logger.info('Purged expired biometric template', { studentId: row.studentId });
        }

        const deletedEvidence = await db
          .delete(attendanceEvidence)
          .where(lt(attendanceEvidence.expiresAt, now))
          .returning({ recordId: attendanceEvidence.recordId });

        const clearedEvidence = await db
          .update(attendanceRecords)
          .set({ evidenceReferenceId: null })
          .where(
            and(
              isNotNull(attendanceRecords.evidenceReferenceId),
              lt(attendanceRecords.evidenceExpiresAt, now)
            )
          )
          .returning({ id: attendanceRecords.id });

        if (clearedEvidence.length > 0 || deletedEvidence.length > 0) {
          logger.info('Purged expired review evidence', {
            deletedImages: deletedEvidence.length,
            clearedRefs: clearedEvidence.length,
          });
        }
      }
    },
    { connection: redis }
  );

  worker.on('failed', (job, err) => {
    logger.error('Retention worker job failed', { jobId: job?.id, error: err.message });
  });

  // Schedule repeatable hourly retention sweep
  retentionQueue
    .add(
      'purge-expired-biometrics',
      {},
      {
        repeat: { every: 60 * 60 * 1000 },
        jobId: 'hourly-privacy-retention-sweep',
      }
    )
    .catch((err) => logger.warn('Failed to register repeatable retention job', { error: err.message }));

  return worker;
}
