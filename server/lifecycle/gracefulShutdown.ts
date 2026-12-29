export interface ClosableServer {
  close(callback: (err?: Error) => void): void;
  closeIdleConnections?: () => void;
  closeAllConnections?: () => void;
}

export interface GracefulShutdownOptions {
  server: ClosableServer;
  onCleanup: () => void | Promise<void>;
  timeoutMs?: number;
  onExit?: (code: number) => void;
  logger?: Pick<Console, 'log' | 'error'>;
}

export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 8000;

/**
 * Creates an idempotent graceful shutdown handler tailored for Cloud Run's 10s SIGTERM window.
 * Closes idle keep-alive sockets immediately, waits up to `timeoutMs` (default 8s),
 * forces open connections closed on timeout, runs cleanup strictly once, and exits cleanly.
 */
export function createGracefulShutdown(
  options: GracefulShutdownOptions,
): (signal: string) => Promise<number> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const onExit = options.onExit ?? ((code: number) => process.exit(code));
  const logger = options.logger ?? console;

  let shutdownPromise: Promise<number> | null = null;
  let cleanedUp = false;

  const runCleanupOnce = async (): Promise<boolean> => {
    if (cleanedUp) return true;
    cleanedUp = true;
    try {
      await options.onCleanup();
      return true;
    } catch (err) {
      logger.error(
        '[shutdown] cleanup failed:',
        err instanceof Error ? err.message : 'unknown error',
      );
      return false;
    }
  };

  return (signal: string): Promise<number> => {
    if (shutdownPromise) return shutdownPromise;

    shutdownPromise = new Promise<number>((resolve) => {
      let settled = false;
      const finish = async (code: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const cleanupOk = await runCleanupOnce();
        const finalCode = code === 0 && cleanupOk ? 0 : 1;
        onExit(finalCode);
        resolve(finalCode);
      };

      const timer = setTimeout(() => {
        logger.error(
          `[shutdown] ${signal} timed out after ${timeoutMs}ms; forcing open connections closed.`,
        );
        try {
          options.server.closeAllConnections?.();
        } catch {
          // best-effort forced close
        }
        void finish(1);
      }, timeoutMs);

      logger.log(`[shutdown] Received ${signal}; draining HTTP connections...`);
      try {
        options.server.close((err) => {
          if (err) {
            logger.error('[shutdown] server close error:', err.message);
            void finish(1);
            return;
          }
          void finish(0);
        });
        options.server.closeIdleConnections?.();
      } catch (err) {
        logger.error(
          '[shutdown] failed to initiate close:',
          err instanceof Error ? err.message : 'unknown error',
        );
        void finish(1);
      }
    });

    return shutdownPromise;
  };
}
