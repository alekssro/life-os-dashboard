/**
 * Runs once when the Next.js server (Node.js runtime) boots.
 * Starts the reminder scheduler that pushes daily task/routine notifications
 * and, when configured, the Home Assistant todo mirror.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { ensureReminderScheduler } = await import('./lib/notifyScheduler');
    ensureReminderScheduler();

    const { ensureHaSyncScheduler } = await import('./lib/haSyncScheduler');
    ensureHaSyncScheduler();
  }
}
