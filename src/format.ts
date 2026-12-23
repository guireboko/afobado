import { diffLines } from './diff.js';
import type { OrderResult, Report, TimelineEvent } from './types.js';

const MAX_DIFF_LINES = 30;

export function formatReport(report: Omit<Report, 'text'>): string {
  const bad = report.orders.filter((order) => !order.ok);
  const total = `${report.orders.length} ${report.orders.length === 1 ? 'order' : 'orders'}`;
  const lines = [
    bad.length === 0
      ? `afobado: ${total} tried, all end like the patient run`
      : `afobado: ${bad.length} of ${total} ${bad.length === 1 ? 'does' : 'do'} not end like the patient run`,
    '',
    ...report.orders.map((order) => `  ${order.ok ? 'same     ' : 'DIFFERENT'}  ${order.name}`),
  ];
  for (const order of bad) lines.push('', ...formatOrder(order, report.patient.ending));
  return lines.join('\n');
}

function formatOrder(order: OrderResult, patient: string): string[] {
  const lines = [`${order.name}:`];
  for (const write of order.extraWrites) {
    lines.push(`  ${write.request} was sent ${times(write.hurried)}, and ${times(write.patient)} in the patient run`);
  }
  if (order.ending === patient) lines.push('  the page looks the same at the end');
  else {
    const diff = diffLines(patient, order.ending);
    lines.push('  - patient', '  + hurried', ...diff.slice(0, MAX_DIFF_LINES).map((line) => `  ${line}`));
    const hidden = diff.length - MAX_DIFF_LINES;
    if (hidden > 0) lines.push(`  (${hidden} more lines, full text in \`report.orders\`)`);
  }
  lines.push('', '  timeline', ...formatTimeline(order.timeline).map((line) => `  ${line}`));
  return lines;
}

const times = (n: number) => (n === 1 ? 'once' : `${n} times`);

function formatTimeline(timeline: TimelineEvent[]): string[] {
  const last = timeline.findLast((event) => event.type === 'answered' && event.changedView);
  return timeline.map((event) => {
    switch (event.type) {
      case 'step':
        return `${event.name}${event.repeat ? ' (again)' : ''}`;
      case 'refused':
        return '    the page did not let the user do it again';
      case 'waited':
        return '    the user had to wait here';
      case 'answered': {
        const status = event.status === null ? 'no answer' : `answered ${event.status}`;
        return `    #${event.request} ${status}${event === last ? '   <- last answer that changed the page' : ''}`;
      }
      case 'sent':
        return `    #${event.request} sent ${event.method} ${shorten(event.url)}`;
      case 'cancelled':
        return `    #${event.request} cancelled by the page`;
    }
  });
}

function shorten(url: string): string {
  const { pathname, search } = new URL(url);
  const path = pathname + search;
  return path.length > 100 ? `${path.slice(0, 97)}...` : path;
}
