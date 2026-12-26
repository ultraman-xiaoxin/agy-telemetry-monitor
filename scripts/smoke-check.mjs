/**
 * Read-only smoke check against local AGY brain transcripts and local processes.
 */
import { buildTelemetrySnapshot } from '../core/aggregator.mjs';

const snap = await buildTelemetrySnapshot({
  scope: 'all',
  range: 'all',
  enrich: false,
  includeProcesses: true,
});

console.log(JSON.stringify({
  generatedAt: snap.meta.generatedAt,
  conversationCount: snap.meta.conversationCount,
  activeConversationId: snap.meta.activeConversationId,
  kpis: snap.kpis,
  quota: snap.quota,
  callStreamCount: snap.callStream.length,
  inFlightCount: snap.inFlight.length,
  heatmapInsights: snap.heatmaps.insights,
  processSummary: snap.processes ? {
    processCount: snap.processes.processCount,
    totalMemoryMB: snap.processes.totalMemoryMB,
    proxyEnvCount: snap.processes.proxyEnv.entries.length,
    liveModel: snap.processes.liveModel ? {
      model: snap.processes.liveModel.model,
      label: snap.processes.liveModel.label,
      source: snap.processes.liveModel.source,
      isGenerating: snap.processes.liveModel.isGenerating,
      inFlightCount: snap.processes.liveModel.inFlight?.length ?? 0,
    } : null,
  } : null,
}, null, 2));
