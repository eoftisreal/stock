export function commitChartSnapshot(
  previous,
  requestContext,
  currentContext,
  candles,
) {
  return requestContext === currentContext
    ? { context: requestContext, candles }
    : previous;
}
export function candlesForContext(snapshot, context) {
  return snapshot.context === context ? snapshot.candles : [];
}
