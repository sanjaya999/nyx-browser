import { app } from 'electron';

for (const flag of [
  'disable-renderer-backgrounding',
  'disable-background-timer-throttling',
  'disable-backgrounding-occluded-windows',
]) app.commandLine.appendSwitch(flag);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-features',
  'CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,UseEcoQoSForBackgroundProcess,BackForwardCache,SpareRendererForSitePerProcess');

// Safe Chromium memory-saving flags for low-RAM systems (preserves GPU acceleration & background audio).
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=384 --optimize-for-size');
app.commandLine.appendSwitch('disk-cache-size', '67108864');
app.commandLine.appendSwitch('media-cache-size', '33554432');
app.commandLine.appendSwitch('renderer-process-limit', '6');
