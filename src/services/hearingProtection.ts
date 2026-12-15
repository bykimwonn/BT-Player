import * as Notifications from 'expo-notifications';
import { useSettings } from '../stores/settingsStore';

// This is deliberately a volume/time heuristic, not a calibrated sound dosimeter.
// Percent slider positions cannot be converted to dBA without headphone sensitivity
// and acoustic calibration, so the UI must not label this as measured safe exposure.
const HIGH_VOLUME_PERCENT = 80;
const WARNING_AFTER_MINUTES = 45;
const REDUCE_AFTER_MINUTES = 60;
const MAX_AUTOMATIC_REDUCTIONS = 4;
const MAX_VOLUME_AFTER_REDUCTION = 60;
let lastTick = 0;
let highVolumeRunMinutes = 0;
let reductionsThisRun = 0;
let notificationPermission: Promise<boolean> | null = null;

async function canNotify(): Promise<boolean> {
  if (!notificationPermission) {
    notificationPermission = (async () => {
      try {
        const current = await Notifications.getPermissionsAsync();
        if (current.granted) return true;
        const requested = await Notifications.requestPermissionsAsync();
        return requested.granted;
      } catch { return false; }
    })();
  }
  return notificationPermission;
}

async function notify(title: string, body: string): Promise<void> {
  if (await canNotify()) {
    try { await Notifications.scheduleNotificationAsync({ content: { title, body }, trigger: null }); } catch { /* notifications are best effort */ }
  }
}

function weekStart(now: number): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  const day = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - day);
  return date.getTime();
}

/** Call once per minute while audio is actively playing. */
export async function monitorHearingExposure(playing: boolean, now = Date.now()): Promise<void> {
  const s = useSettings.getState();
  if (!s.hearingProtectionEnabled) {
    lastTick = now;
    highVolumeRunMinutes = 0;
    reductionsThisRun = 0;
    return;
  }
  const elapsedMinutes = lastTick ? Math.max(0, Math.min(2, (now - lastTick) / 60_000)) : 0;
  lastTick = now;
  if (!playing) {
    highVolumeRunMinutes = 0;
    reductionsThisRun = 0;
    return;
  }
  if (s.hearingExposureWeekStart !== weekStart(now)) {
    s.set('hearingExposureWeekStart', weekStart(now));
    s.set('hearingExposureMinutes', 0);
    s.set('hearingLastWarningAt', 0);
  }
  const appVolume = s.hearingProtectionEnabled
    ? Math.min(s.volumePercent, s.hearingProtectionLimitPercent)
    : s.volumePercent;
  if (appVolume < HIGH_VOLUME_PERCENT) {
    highVolumeRunMinutes = 0;
    reductionsThisRun = 0;
    return;
  }
  highVolumeRunMinutes += elapsedMinutes;
  s.set('hearingExposureMinutes', Math.min(10080, s.hearingExposureMinutes + elapsedMinutes));

  if (highVolumeRunMinutes >= WARNING_AFTER_MINUTES && now - s.hearingLastWarningAt > 30 * 60_000) {
    s.set('hearingLastWarningAt', now);
    await notify('Take a listening break', `BT Player has been playing at a high app volume for about ${Math.floor(highVolumeRunMinutes)} minutes. Consider lowering the volume or taking a quiet break. This is a volume/time estimate, not a dB measurement.`);
  }
  if (!s.hearingAutoReduceEnabled || highVolumeRunMinutes < REDUCE_AFTER_MINUTES || reductionsThisRun >= MAX_AUTOMATIC_REDUCTIONS) return;

  const currentAppVolume = s.hearingProtectionEnabled
    ? Math.min(s.volumePercent, s.hearingProtectionLimitPercent)
    : s.volumePercent;
  const next = Math.max(MAX_VOLUME_AFTER_REDUCTION, currentAppVolume - 10);
  if (next < currentAppVolume) {
    s.set('volumePercent', next);
    reductionsThisRun += 1;
    // Restart the timer after reducing, so it cannot rapidly ratchet down.
    highVolumeRunMinutes = 0;
    await notify('Volume reduced automatically', `BT Player lowered app volume to ${next}% after extended high-volume listening. You can adjust it in the app. This is not a calibrated safe-level measurement.`);
  }
}

export function hearingExposureSummary(): { minutesThisWeek: number; elapsedWeek: number; referenceNote: string } {
  const s = useSettings.getState();
  const start = s.hearingExposureWeekStart;
  const minutes = start === weekStart(Date.now()) ? s.hearingExposureMinutes : 0;
  return {
    minutesThisWeek: Math.round(minutes),
    elapsedWeek: Math.max(0, Date.now() - (start || weekStart(Date.now()))),
    referenceNote: `WHO-ITU guidance describes reference allowances of 80 dBA for 40 hours/week for adults and 75 dBA for 40 hours/week for a more conservative mode. BT Player cannot estimate your headphone dBA, so this feature does not claim to measure those allowances.`,
  };
}

export function resetHearingMonitorForTests(): void {
  lastTick = 0;
  highVolumeRunMinutes = 0;
  reductionsThisRun = 0;
  notificationPermission = null;
}
