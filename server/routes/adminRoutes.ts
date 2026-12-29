import { Router, type Request, type Response } from 'express';
import { getAccountRepository } from '../auth/accountStore.js';
import { getActiveDbProvider, getProfileRepository } from '../game/profileStore.js';
import { getSessionRepository } from '../game/sessionStore.js';
import { getAuthContext, requireAdmin, requireAuth } from '../middleware/authMiddleware.js';
import { createIpRateLimiter } from '../middleware/rateLimit.js';

/**
 * Minimal RBAC-protected admin router exposing strictly non-sensitive operational status.
 * No user-management mutation endpoints or public admin registration exist in Phase 2B Step 2.
 */
export function createAdminRouter(): Router {
  const router = Router();
  const adminLimiter = createIpRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    label: 'admin status',
  });

  router.use(adminLimiter, requireAuth, requireAdmin);

  router.get('/status', async (req: Request, res: Response) => {
    const ctx = getAuthContext(req);
    if (ctx.kind !== 'account' || ctx.account.role !== 'admin') {
      res.status(403).json({
        error: 'ADMIN_REQUIRED',
        message: 'Administrator privileges are required to access this resource.',
      });
      return;
    }

    try {
      const accountRepo = getAccountRepository();
      const profileRepo = getProfileRepository();
      const sessionRepo = getSessionRepository();

      const [totalAccounts, totalProfiles, activeInvestigationSessions, auditLogs] =
        await Promise.all([
          accountRepo.count(),
          profileRepo.count(),
          sessionRepo.count(),
          accountRepo.listAuditLogs(10),
        ]);

      await accountRepo.appendAuditLog?.({
        actorAccountId: ctx.account.id,
        action: 'admin_status_viewed',
        targetAccountId: null,
      });

      res.status(200).json({
        ok: true,
        dbProvider: getActiveDbProvider(),
        sessionProvider: sessionRepo.provider,
        accountProvider: accountRepo.provider,
        totalAccounts,
        totalProfiles,
        activeInvestigationSessions,
        recentAuditEvents: auditLogs.map((entry) => ({
          id: entry.id,
          action: entry.action,
          actorAccountId: entry.actorAccountId,
          targetAccountId: entry.targetAccountId,
          metadata: entry.metadata,
          createdAt: entry.createdAt,
        })),
      });
    } catch (err) {
      console.error(
        '[GET /api/admin/status] failed:',
        err instanceof Error ? err.message : 'unknown error',
      );
      res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: 'Unable to retrieve administrative status.',
      });
    }
  });

  return router;
}
