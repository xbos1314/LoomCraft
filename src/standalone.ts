import { loadLoomCraftEnv, getServerPort, resolveLoomCraftDataDir, isHttpsRequired, isPlaintextLoginAllowed } from './config/env.js';
import { describeLoginCaptchaPolicy } from './auth/captcha-policy.js';
import { describeCredentialKeyPolicy } from './auth/credential-key.js';
import { initStandaloneRuntime, shutdownStandaloneRuntime } from './engine/bootstrap.js';
import { startHttpServer, stopHttpServer } from './http/server.js';
import { startChatClawWsServer, stopChatClawWsServer } from './websocket/server.js';
import { logger } from './util/logger.js';

/**
 * LoomCraft standalone entry point (decision D4: package `loomcraft`,
 * data dir `~/.loomcraft`, port `9888`).
 *
 * There is no host process to load this as a plugin any more: `node dist/standalone.js`
 * is the whole server — HTTP + WebSocket + agent engine in one process.
 */

loadLoomCraftEnv();

async function main(): Promise<void> {
  const port = getServerPort();
  logger.info(`LoomCraft data dir: ${resolveLoomCraftDataDir()}`);

  // Announce the login protection posture: "why can I not log in" is otherwise
  // impossible to diagnose from the console after an upgrade.
  const loginPolicy = describeLoginCaptchaPolicy();
  if (loginPolicy.mode === 'off') {
    logger.warn(loginPolicy.summary);
  } else {
    logger.info(loginPolicy.summary);
  }
  for (const hint of loginPolicy.hints) logger.info(`  note: ${hint}`);

  // Credential envelope posture: which key is live, where it came from, and
  // whether plaintext logins are still tolerated. All three decide whether a
  // user can log in at all, so none of them may be silent.
  logger.info(describeCredentialKeyPolicy());
  if (!isPlaintextLoginAllowed()) {
    logger.info('  plaintext login: refused (LOOMCRAFT_ALLOW_PLAINTEXT_LOGIN=0)');
  } else {
    logger.info('  plaintext login: still accepted (set LOOMCRAFT_ALLOW_PLAINTEXT_LOGIN=0 once every client uses HTTPS)');
  }
  if (isHttpsRequired()) {
    logger.info('  https required for POST /auth (loopback exempt)');
  }

  await initStandaloneRuntime();

  const server = await startHttpServer({ port });
  await startChatClawWsServer({
    server,
    log: (...args: unknown[]) => logger.info(args.map(String).join(' ')),
    maxConnections: Number(process.env.LOOMCRAFT_MAX_CONNECTIONS || 200),
    heartbeatInterval: Number(process.env.LOOMCRAFT_HEARTBEAT_INTERVAL || 30000),
  });

  logger.info(`LoomCraft standalone server listening on http://0.0.0.0:${port}`);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}, shutting down gracefully...`);
    try {
      await shutdownStandaloneRuntime();
      await stopChatClawWsServer();
      await stopHttpServer();
    } catch (err) {
      logger.error(`Shutdown error: ${String(err)}`);
    }
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error(`Fatal startup error: ${String(err)}`);
  process.exit(1);
});
