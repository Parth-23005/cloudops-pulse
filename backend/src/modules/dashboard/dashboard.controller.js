import { getDashboardSummary } from './dashboard.service.js';

export async function getDashboardSummaryController(request, response) {
  // Pass raw query strings through so dashboard.service.js normalizes the UTC
  // range once using the shared contract (no duplicate Date conversion).
  const summary = await getDashboardSummary({
    from: request.query.from,
    to: request.query.to,
  });
  return response.json({ data: summary });
}
